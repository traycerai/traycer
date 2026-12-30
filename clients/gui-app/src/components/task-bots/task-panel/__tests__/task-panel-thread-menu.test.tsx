/**
 * A thread's own menu in the Bots panel: Rename, Archive or
 * Unarchive, Share with task or Make private, and Delete, from the row's
 * context menu and its "...". The real tab and rows over a real open-epic
 * store; only the writes the menu sends, the task's cloud chats and the
 * activity the host reports are replaced, so each write is a spy.
 */
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  PARENT_BOT_PRIVATE_TOOLTIP,
  UNPUBLISHED_SHARING_TOOLTIP,
} from "@/lib/chats/chat-sharing-ux";
import {
  setCloudChats,
  setCloudSharingDefault,
  setRunningChats,
} from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { SET_CLOUD_CHAT_VISIBILITY_METHOD } from "@/hooks/epic/use-chat-sharing-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type {
  ArchiveChatMutationInput,
  DeleteChatMutationInput,
} from "@/hooks/epic/use-epic-chat-mutations";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { PreviewChatRoleChangeResponse } from "@traycer/protocol/host/epic/chat-role-change";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { epicMutationKeys, queryKeys } from "@/lib/query-keys";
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
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import {
  hasPrimaryFocusIntent,
  registerPrimaryFocusEndpoint,
  requestPrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelScrollerContext } from "../task-rail-context";
import { useOpenTaskBots } from "../use-task-bots";

const confirmationFocus = vi.hoisted(() => ({
  completed: null as (() => void) | null,
  presented: 0,
}));
vi.mock(
  "@/components/ui/confirm-destructive-dialog",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/ui/confirm-destructive-dialog")
      >();
    return {
      ...actual,
      ConfirmDestructiveDialog: (
        props: import("@/components/ui/confirm-destructive-dialog").ConfirmDestructiveDialogProps,
      ) => (
        <actual.ConfirmDestructiveDialog
          {...props}
          onPresent={() => {
            confirmationFocus.presented += 1;
            props.onPresent?.();
          }}
          onFocusReturnComplete={() => {
            props.onFocusReturnComplete?.();
            confirmationFocus.completed?.();
          }}
        />
      ),
    };
  },
);

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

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
vi.mock("@/hooks/epic/use-epic-session-host-client", () => {
  const client = {
    getActiveHostId: () => "host-a",
    onChange: () => () => undefined,
  };
  return { useEpicSessionHostClient: () => client };
});
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => ({
    update: () => undefined,
    stopWork: null,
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

const pointer = vi.hoisted(() => ({ coarse: false }));
vi.mock("@/hooks/ui/use-coarse-pointer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-coarse-pointer")>()),
  useCoarsePointer: () => pointer.coarse,
}));
const sends = vi.hoisted(() => ({
  archive: vi.fn<(input: ArchiveChatMutationInput) => Promise<void>>(),
  rename: vi.fn(),
  deleteChat:
    vi.fn<
      (
        input: DeleteChatMutationInput,
      ) => Promise<{ deleted: boolean; publicationChatId: null }>
    >(),
  visibility: vi.fn(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChat: () =>
    useMutation({
      mutationKey: epicMutationKeys.setChatArchived(),
      mutationFn: async (input: ArchiveChatMutationInput) => {
        await sends.archive(input);
      },
    }),
  useEpicRenameChat: () => ({ mutateAsync: sends.rename, isPending: false }),
  useEpicDeleteChat: () =>
    useMutation({
      mutationFn: (input: DeleteChatMutationInput) => sends.deleteChat(input),
      retry: false,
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

// The confirm dialog asks the thread's computer what it can change. No
// connection reaches one here, so the answer is put in the query cache.
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientBindingFor: () => null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

const changes = vi.hoisted(() => ({ changeChatRole: vi.fn() }));
vi.mock("@/lib/chat-role-change/change-chat-role", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chat-role-change/change-chat-role")
  >()),
  changeChatRole: changes.changeChatRole,
}));

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "epic-thread-menu";
const HOST = "host-a";
const ME = "user-1";
const TAB = "tab-1";
const BOT = "bot-1";
const LIVE = "t-live";
const OLD_BOT = "bot-old";

function thread(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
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

function bot(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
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
): CloudChatSummaryV16 {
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
  const chats = [
    bot(BOT, "Release helper", {}),
    thread(LIVE, "Live thread", {}),
    thread("t-old", "Old thread", { archivedAt: 50 }),
    bot(OLD_BOT, "Retired bot", { archivedAt: 40 }),
    thread("t-old-bot", "Retired bot thread", {
      threadOf: OLD_BOT,
      archivedAt: 41,
    }),
    ...extra,
  ];
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  act(() => {
    handle.store.setState({
      tree: fixtureTreeSlice(chats.map((chat) => ({ ...chat, type: "chat" }))),
      snapshotLoaded: true,
      chatRecordListAuthoritative: true,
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
          chatCreateReadiness: "ready",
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

function BotsTab() {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB}
      sessionHostId={HOST}
      bots={bots}
      frontBotId={null}
    />
  );
}

function Scroller(props: { readonly children: ReactNode }): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

function renderTab(_tab: "bots", inDrawer: boolean): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TooltipsSuppressedProvider value={false}>
          <EpicSessionContext
            value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}
          >
            <TaskPanelDrawerContext value={inDrawer ? () => undefined : null}>
              <Scroller>
                <BotsTab />
              </Scroller>
            </TaskPanelDrawerContext>
          </EpicSessionContext>
        </TooltipsSuppressedProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** What the thread's computer answered when asked what it can change. */
function answerSupportedChanges(client: QueryClient): void {
  client.setQueryData(
    [
      ...queryKeys.hostMethod<HostRpcRegistry, "epic.previewChatRoleChange">(
        HOST,
        "epic.previewChatRoleChange",
        { kind: "supported", epicId: EPIC_ID },
      ),
      ME,
    ],
    {
      kind: "supported",
      changes: [{ from: "thread", to: "bot" }],
      undo: true,
    } satisfies PreviewChatRoleChangeResponse,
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
  "epic.reparentChat": { major: 1, minor: 1 },
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.deleteChat": { major: 1, minor: 2 },
  "epic.renameChat": { major: 1, minor: 1 },
  "epic.previewChatRoleChange": { major: 1, minor: 0 },
  "epic.changeChatRole": { major: 1, minor: 0 },
  [SET_CLOUD_CHAT_VISIBILITY_METHOD]: { major: 1, minor: 1 },
};

beforeEach(() => {
  taskPanelLayout.reset();
  for (const spy of Object.values(sends)) spy.mockReset();
  changes.changeChatRole.mockReset();
  changes.changeChatRole.mockResolvedValue(undefined);
  sends.rename.mockResolvedValue({});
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
  assistant.task = false;
  pointer.coarse = false;
  cleanup();
  resetPrimaryFocusCoordinatorForTests();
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

const THREAD_MENU = [
  "Rename",
  "Archive",
  "Share with task",
  "Make bot…",
  "Delete",
];

const WITHOUT_ROLE_CHANGE = Object.fromEntries(
  Object.entries(MANAGE_METHODS).filter(
    ([method]) =>
      method !== "epic.previewChatRoleChange" &&
      method !== "epic.changeChatRole",
  ),
);

it("offers no Make bot on a host without the role change methods", async () => {
  recordNegotiatedHostManifest(HOST, WITHOUT_ROLE_CHANGE);
  renderTab("bots", false);
  await openMore(LIVE);
  expect(entryLabels()).toEqual([
    "Rename",
    "Archive",
    "Share with task",
    "Delete",
  ]);
});

it("hides promotion if the host reconnects without the role change methods", async () => {
  renderTab("bots", false);
  await openMore(LIVE);
  await userEvent.click(screen.getByRole("menuitem", { name: "Make bot…" }));
  await screen.findByRole("dialog");
  act(() => {
    recordNegotiatedHostManifest(HOST, WITHOUT_ROLE_CHANGE);
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(changes.changeChatRole).not.toHaveBeenCalled();
});

it("dismisses promotion when edit permission is lost", async () => {
  renderTab("bots", false);
  await openMore(LIVE);
  await userEvent.click(screen.getByRole("menuitem", { name: "Make bot…" }));
  await screen.findByRole("dialog");
  setRole(null);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(changes.changeChatRole).not.toHaveBeenCalled();
});

it("requires confirmation before promoting a thread on its own host", async () => {
  const client = renderTab("bots", false);
  answerSupportedChanges(client);
  await openMore(LIVE);
  const user = userEvent.setup();
  await user.click(screen.getByRole("menuitem", { name: "Make bot…" }));
  await screen.findByRole("dialog");
  expect(changes.changeChatRole).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Make bot" }));
  expect(changes.changeChatRole).toHaveBeenCalledWith(
    {
      epicId: EPIC_ID,
      hostId: HOST,
      chats: [{ id: LIVE, kind: "thread" }],
      place: { kind: "bot" },
    },
    expect.anything(),
  );
});

describe.each<MenuKind>(["more", "context"])(
  "an own thread in the Bots tab, from its %s menu",
  (kind) => {
    it("lists the thread management actions in order", async () => {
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
        "Make bot…",
        "Delete",
      ]);
    });

    it.each(["private", "task"] as const)(
      "offers no sharing or Make bot entry in the assistant task (%s thread)",
      async (visibility) => {
        assistant.task = true;
        setCloudChats([published(LIVE, visibility)]);
        renderTab("bots", false);
        await OPENERS[kind](LIVE);

        expect(entryLabels()).toEqual(["Rename", "Archive", "Delete"]);
      },
    );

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

      const share = await screen.findByRole("menuitem", {
        name: "Share with task",
        description: UNPUBLISHED_SHARING_TOOLTIP,
      });
      expect(isDisabled(share)).toBe(true);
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
      await user.click(
        within(dialog).getByRole("button", { name: "Delete thread" }),
      );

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

describe("a thread's Share with task under a private bot", () => {
  function privateBotCloudRows(
    thread: Partial<CloudChatSummaryV16>,
    botRow: Partial<CloudChatSummaryV16>,
    stateDefault: boolean,
  ): void {
    setCloudChats([
      {
        ...published(BOT, "private"),
        chatKind: "bot",
        ownVisibility: "private",
        ...botRow,
      },
      {
        ...published(LIVE, "private"),
        chatKind: "thread",
        threadOf: BOT,
        ownVisibility: "task",
        ...thread,
      },
    ]);
    if (stateDefault) setCloudSharingDefault("task");
  }

  function recordHierarchyManifest(): void {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(HOST, {
      ...MANAGE_METHODS,
      "epic.listCloudChats": { major: 1, minor: 6 },
      [SET_CLOUD_CHAT_VISIBILITY_METHOD]: { major: 1, minor: 2 },
    });
  }

  it.each<MenuKind>(["more", "context"])(
    "is disabled with the bot-private tooltip, and sends nothing, from its %s menu",
    async (kind) => {
      recordHierarchyManifest();
      privateBotCloudRows({}, {}, true);
      renderTab("bots", false);
      await OPENERS[kind](LIVE);

      const share = await screen.findByTestId(
        entryId(kind, "share-item", LIVE).replace(
          "context-share-item",
          "context-share",
        ),
      );
      expect(share.textContent).toContain("Share with task");
      expect(isDisabled(share)).toBe(true);
      expect(share.textContent).toContain(PARENT_BOT_PRIVATE_TOOLTIP);
      await userEvent.setup().click(share);
      expect(sends.visibility).not.toHaveBeenCalled();
    },
  );

  it("keeps today's behaviour on a list that states no sharing default", async () => {
    recordHierarchyManifest();
    privateBotCloudRows({}, {}, false);
    renderTab("bots", false);
    await OPENERS.more(LIVE);

    const share = await screen.findByTestId(
      entryId("more", "share-item", LIVE),
    );
    expect(isDisabled(share)).toBe(false);
  });

  it("stays enabled when the bot is shared", async () => {
    recordHierarchyManifest();
    privateBotCloudRows(
      {},
      { visibility: "task", ownVisibility: "task" },
      true,
    );
    renderTab("bots", false);
    await OPENERS.more(LIVE);

    const share = await screen.findByTestId(
      entryId("more", "share-item", LIVE),
    );
    expect(isDisabled(share)).toBe(false);
  });

  it.each([
    {
      why: "the bot row states no ownVisibility",
      record: true,
      botRow: { ownVisibility: undefined },
    },
    {
      why: "the host is below the hierarchy versions",
      record: false,
      botRow: {},
    },
  ])("keeps today's behaviour when $why", async ({ record, botRow }) => {
    if (record) recordHierarchyManifest();
    privateBotCloudRows({}, botRow, true);
    renderTab("bots", false);
    await OPENERS.more(LIVE);

    const share = await screen.findByTestId(
      entryId("more", "share-item", LIVE),
    );
    expect(isDisabled(share)).toBe(false);
    await userEvent.setup().click(share);
    expect(sends.visibility).toHaveBeenCalledWith({
      taskId: EPIC_ID,
      chatId: LIVE,
      visibility: "task",
    });
  });
});

describe("the thread's menu on a phone", () => {
  it("shows the more button without hover", () => {
    renderTab("bots", true);

    const more = screen.getByTestId(`epic-sidebar-more-${LIVE}`);
    expect(more.className).toContain("opacity-100");
    expect(more.getAttribute("aria-label")).toBe(
      "Thread actions for Live thread",
    );
  });

  it("lists no entry that moves the thread on touch, where rows drag after a hold", () => {
    pointer.coarse = true;
    renderTab("bots", true);
    openContext(LIVE);

    expect(entryLabels()).toEqual(THREAD_MENU);
  });
});

describe('focus after closing what a thread\'s "…" opened', () => {
  /** The press WebKit gives a button: its pointerdown, with no focus moved to it. */
  function pressMoreUnfocused(): void {
    const search = screen.getByTestId("task-panel-bots-search-input");
    act(() => search.focus());
    const more = screen.getByTestId(`epic-sidebar-more-${LIVE}`);
    expect(document.activeElement).toBe(search);
    fireEvent.pointerDown(more, { button: 0 });
  }

  const CLOSES = [
    {
      how: "Cancel",
      close: async (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    },
    {
      how: "Escape",
      close: async (user: UserEvent) => user.keyboard("{Escape}"),
    },
  ] as const;

  it('returns to the "…" when its menu closes on Escape', async () => {
    renderTab("bots", false);
    pressMoreUnfocused();
    await screen.findByRole("menu");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByTestId(`epic-sidebar-more-${LIVE}`),
      ),
    );
  });

  it.each(CLOSES)(
    'returns to the "…" when the delete confirmation closes on $how',
    async ({ close }) => {
      renderTab("bots", false);
      pressMoreUnfocused();
      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId(entryId("more", "delete", LIVE)),
      );
      const dialog = await screen.findByRole("dialog");
      await close(user);
      await waitFor(() => expect(dialog.isConnected).toBe(false));
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByTestId(`epic-sidebar-more-${LIVE}`),
        ),
      );
    },
  );
});

describe("Show archived in the Bots tab", () => {
  it("lists an archived thread of a live bot under it, beside the N archived threads line", () => {
    showArchived(true);
    renderTab("bots", false);

    const rows = screen.getAllByTestId("task-panel-archived-thread-row");
    const old = rows.find((row) => row.dataset.chatId === "t-old");
    expect(old?.textContent).toContain("Old thread");
    expect(old?.closest("[data-row-key]")?.getAttribute("data-row-key")).toBe(
      "archived-thread:t-old",
    );
    expect(
      screen.getByTestId("task-panel-archived-threads-row").textContent,
    ).toContain("1 archived thread");
    expect(
      within(screen.getByTestId("task-panel-archived-threads-row")).queryByRole(
        "button",
      ),
    ).toBeNull();
  });

  it("offers Unarchive and Delete on it, and Unarchive brings back that thread", async () => {
    setCloudChats([published("t-old", "private")]);
    showArchived(true);
    renderTab("bots", false);
    await openMore("t-old");

    expect(entryLabels()).toEqual([
      "Rename",
      "Unarchive",
      "Share with task",
      "Make bot…",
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
    expect(
      rows
        .find((row) => row.dataset.chatId === "t-old-bot")
        ?.closest("[data-row-key]")
        ?.getAttribute("data-row-key"),
    ).toBe("archived-thread:t-old-bot");
  });

  function mountManyArchivedThreads(): QueryClient {
    const count = 2_000;
    warmTaskWith(
      Array.from({ length: count }, (_, index) =>
        thread(
          `bulk-${String(index).padStart(4, "0")}`,
          index === 0 ? "" : `Archived ${String(index)}`,
          { threadOf: OLD_BOT, archivedAt: 10_000 - index },
        ),
      ),
    );
    showArchived(true);
    taskPanelLayout.setViewport(240);
    return renderTab("bots", false);
  }

  it("windows thousands of archived threads and holds their menu, rename and confirmation while scrolling", async () => {
    const target = "bulk-0001";
    mountManyArchivedThreads();
    const rows = screen.getAllByTestId("task-panel-archived-thread-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(80);
    expect(rows.some((row) => row.dataset.chatId === "bulk-0000")).toBe(true);
    const host = screen.getByTestId(`task-panel-thread-menu-host-${target}`);
    const user = userEvent.setup();
    await openMore(target);
    expect(screen.getByRole("menu")).not.toBeNull();
    taskPanelLayout.scrollTo(50_000);
    expect(host.isConnected).toBe(true);
    expect(screen.getByRole("menu")).not.toBeNull();
    await user.click(
      await screen.findByTestId(entryId("more", "rename", target)),
    );
    const input = await screen.findByTestId(
      `task-panel-thread-rename-input-${target}`,
    );
    taskPanelLayout.scrollTo(55_000);
    expect(host.isConnected).toBe(true);
    expect(input.isConnected).toBe(true);
    await user.keyboard("{Escape}");

    taskPanelLayout.scrollTo(0);
    const opener = screen.getByTestId(`epic-sidebar-more-${target}`);
    act(() => opener.focus());
    expect(document.activeElement).toBe(opener);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menu")).not.toBeNull();
    const deleteHost = screen.getByTestId(
      `task-panel-thread-menu-host-${target}`,
    );
    taskPanelLayout.scrollTo(50_000);
    await user.click(
      await screen.findByTestId(entryId("more", "delete", target)),
    );
    const dialog = await screen.findByRole("dialog");
    taskPanelLayout.scrollTo(55_000);
    expect(deleteHost.isConnected).toBe(true);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      screen.queryAllByTestId("task-panel-archived-thread-row").length,
    ).toBeLessThan(80);
    const trigger = screen.getByTestId(`epic-sidebar-more-${target}`);
    expect(document.activeElement).not.toBe(trigger);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("leaves a pending primary focus intent in charge after closing an off-window confirmation", async () => {
    const target = "bulk-0001";
    mountManyArchivedThreads();
    render(
      <PrimaryFocusCoordinatorProvider>{null}</PrimaryFocusCoordinatorProvider>,
    );
    const user = userEvent.setup();
    const trigger = screen.getByTestId(`epic-sidebar-more-${target}`);
    act(() => trigger.focus());
    await user.keyboard("{Enter}");
    const host = screen.getByTestId(`task-panel-thread-menu-host-${target}`);
    taskPanelLayout.scrollTo(50_000);
    await user.click(
      await screen.findByTestId(entryId("more", "delete", target)),
    );
    const dialog = await screen.findByRole("dialog");
    const focusTarget = {
      kind: "composer" as const,
      surfaceId: "future-composer",
    };
    requestPrimaryFocus(focusTarget);
    expect(hasPrimaryFocusIntent(() => true)).toBe(true);
    const completed = new Promise<void>((resolve) => {
      confirmationFocus.completed = resolve;
    });
    try {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      expect(document.activeElement).toBe(document.body);
      fireEvent.keyDown(dialog, { key: "Escape" });
      await completed;
      expect(hasPrimaryFocusIntent(() => true)).toBe(true);
      expect(document.activeElement).not.toBe(trigger);
      expect(host.isConnected).toBe(false);
      const endpoint = document.createElement("textarea");
      document.body.append(endpoint);
      const unregister = registerPrimaryFocusEndpoint(focusTarget, {
        focus: (isCurrent) => {
          if (isCurrent()) endpoint.focus();
        },
        containsActiveElement: (active) => active === endpoint,
        isEligible: () => endpoint.isConnected,
      });
      try {
        expect(document.activeElement).toBe(endpoint);
      } finally {
        unregister();
        endpoint.remove();
      }
    } finally {
      confirmationFocus.completed = null;
    }
  });

  it("does not pin a row when Delete and demotion are batched before presentation", async () => {
    const target = "bulk-0001";
    mountManyArchivedThreads();
    await openMore(target);
    const host = screen.getByTestId(`task-panel-thread-menu-host-${target}`);
    const shell = host.closest<HTMLElement>("[data-index]");
    if (shell === null)
      throw new Error("the archived thread has no virtual shell");
    expect(Number(shell.dataset.index)).toBeGreaterThan(0);
    taskPanelLayout.scrollTo(50_000);
    expect(host.isConnected).toBe(true);
    const entry = await screen.findByTestId(entryId("more", "delete", target));
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task is not warm");
    confirmationFocus.presented = 0;
    let selected = false;
    entry.addEventListener(
      "menu.itemSelect",
      () => {
        selected = true;
        handle.store.setState({
          permissionRole: null,
          confirmedPermissionRole: null,
        });
      },
      { once: true },
    );
    act(() => {
      entry.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toBe(true);
    expect(confirmationFocus.presented).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sends.deleteChat).not.toHaveBeenCalled();
    act(() => screen.getByTestId("task-panel-bots-search-input").focus());
    taskPanelLayout.scrollTo(55_000);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(host.isConnected).toBe(false);
  });

  it("holds an off-window archived thread while its individual Unarchive is pending", async () => {
    const target = "bulk-0001";
    mountManyArchivedThreads();
    const user = userEvent.setup();
    await openMore(target);
    const host = screen.getByTestId(`task-panel-thread-menu-host-${target}`);
    const shell = host.closest<HTMLElement>("[data-index]");
    if (shell === null)
      throw new Error("the archived thread has no virtual shell");
    expect(Number(shell.dataset.index)).toBeGreaterThan(0);
    expect(Number(shell.dataset.index)).toBeLessThan(30);
    taskPanelLayout.scrollTo(50_000);
    expect(host.isConnected).toBe(true);
    expect(screen.getByRole("menu")).not.toBeNull();
    expect(
      screen
        .getAllByTestId("task-panel-archived-thread-row")
        .some((candidate) => {
          const id = candidate.dataset.chatId ?? "";
          const index = Number(id.replace("bulk-", ""));
          return id.startsWith("bulk-") && index > 1_000 && index < 1_900;
        }),
    ).toBe(true);

    let complete: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      complete = resolve;
    });
    let reportStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      reportStarted = resolve;
    });
    sends.archive.mockImplementation((input: ArchiveChatMutationInput) => {
      expect(input).toEqual({
        epicId: EPIC_ID,
        chatId: target,
        hostId: HOST,
        archived: false,
      });
      reportStarted();
      return held;
    });
    const observer: { current: MutationObserver | null } = { current: null };
    try {
      await user.click(
        await screen.findByTestId(`epic-sidebar-archive-item-${target}`),
      );
      expect(screen.queryByRole("menu")).toBeNull();
      const search = screen.getByTestId("task-panel-bots-search-input");
      act(() => search.focus());
      expect(document.activeElement).toBe(search);
      expect(host.isConnected).toBe(true);
      await act(() => started);
      expect(screen.getByTestId(`task-panel-thread-menu-host-${target}`)).toBe(
        host,
      );
      const detached = new Promise<void>((resolve) => {
        observer.current = new MutationObserver(() => {
          if (host.isConnected) return;
          observer.current?.disconnect();
          resolve();
        });
        observer.current.observe(document.body, {
          childList: true,
          subtree: true,
        });
      });
      await act(async () => {
        complete();
        await held;
      });
      await detached;
      expect(host.isConnected).toBe(false);
    } finally {
      complete();
      observer.current?.disconnect();
    }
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

  it("reports a set-aside thread as a thread", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderTab("bots", false);
    setAside([LIVE]);

    fireEvent.click(
      within(screen.getAllByTestId("task-panel-thread-row")[0]).getByRole(
        "button",
        { name: "Report issue" },
      ),
    );

    expect(useDesktopDialogStore.getState().reportIssueContext?.title).toBe(
      "This thread couldn't be updated",
    );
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

  it("reports itself as a thread", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    showArchived(true);
    renderTab("bots", false);
    setAside(["t-old"]);

    const row = screen
      .getAllByTestId("task-panel-archived-thread-row")
      .find((candidate) => candidate.dataset.chatId === "t-old");
    if (row === undefined) throw new Error("no archived thread row");
    fireEvent.click(within(row).getByRole("button", { name: "Report issue" }));

    expect(useDesktopDialogStore.getState().reportIssueContext?.title).toBe(
      "This thread couldn't be updated",
    );
  });
});

describe("an archived bot's menu", () => {
  const UNARCHIVE_OLD_BOT = {
    epicId: EPIC_ID,
    chatId: OLD_BOT,
    hostId: HOST,
    archived: false,
  };

  it.each(["more", "context"] as const)(
    "offers only Unarchive (%s), which brings back the bot alone",
    async (kind) => {
      showArchived(true);
      renderTab("bots", false);
      if (kind === "more") await openMore(OLD_BOT);
      else
        fireEvent.contextMenu(
          screen.getByTestId(`task-panel-bot-menu-host-${OLD_BOT}`),
          { clientX: 40, clientY: 12 },
        );
      const unarchive = await screen.findByRole("menuitem", {
        name: "Unarchive",
      });
      expect(entryLabels()).toEqual(["Unarchive"]);

      await userEvent.setup().click(unarchive);

      await waitFor(() => {
        expect(sends.archive.mock.calls).toEqual([[UNARCHIVE_OLD_BOT]]);
      });
    },
  );

  it("is there for a set-aside bot, which does not open", async () => {
    showArchived(true);
    setAside([OLD_BOT]);
    renderTab("bots", false);

    const row = screen.getByTestId("task-panel-archived-bot-row");
    expect(within(row).getAllByRole("button")).toEqual([
      screen.getByTestId(`epic-sidebar-more-${OLD_BOT}`),
    ]);
    await openMore(OLD_BOT);
    await userEvent
      .setup()
      .click(await screen.findByRole("menuitem", { name: "Unarchive" }));
    await waitFor(() => {
      expect(sends.archive.mock.calls).toEqual([[UNARCHIVE_OLD_BOT]]);
    });
  });

  it("shows Unarchive disabled while the task has no connection", async () => {
    showArchived(true);
    renderTab("bots", false);
    setConnection("closed");
    await openMore(OLD_BOT);

    const unarchive = await screen.findByRole("menuitem", {
      name: "Unarchive",
    });
    expect(isDisabled(unarchive)).toBe(true);
    fireEvent.click(unarchive);
    expect(sends.archive).not.toHaveBeenCalled();
  });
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
    "lists $what with its fallback title, its menu and its place in the count",
    async ({ extra }) => {
      setCloudChats([published("t-blank", "private")]);
      warmTaskWith([thread("t-blank", "", { archivedAt: 60, ...extra })]);
      showArchived(true);
      renderTab("bots", false);

      expect(archivedRow("t-blank").textContent).toContain(FALLBACK);
      expect(
        archivedRow("t-blank")
          .closest("[data-row-key]")
          ?.getAttribute("data-row-key"),
      ).toBe("archived-thread:t-blank");
      expect(
        screen.getByTestId("task-panel-archived-threads-row").textContent,
      ).toContain("2 archived threads");
      await openMore("t-blank");
      expect(entryLabels()).toEqual([
        "Rename",
        "Unarchive",
        "Share with task",
        "Make bot…",
        "Delete",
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
      "Make bot…",
      "Delete",
    ]);
    expect(
      screen.getByTestId("task-panel-archived-threads-row").textContent,
    ).toContain("2 archived threads");
  });

  it("lists a titled archived thread under an untitled archived bot, with the bot's own row and fallback title", () => {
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

describe("an open delete confirmation in the bots tab", () => {
  async function openConfirmation(): Promise<void> {
    renderTab("bots", false);
    await openMore(LIVE);
    await userEvent
      .setup()
      .click(await screen.findByTestId(`epic-sidebar-delete-${LIVE}`));
    expect(await screen.findByRole("dialog")).not.toBeNull();
  }

  it("keeps the thread-only question while a worker computer returns, then refreshes on failure", async () => {
    const remote = "worker-computer";
    warmTaskWith([
      chatProjection("worker", {
        title: "Release reviewer",
        chatKind: "agent",
        hostId: remote,
        userId: ME,
        parentId: LIVE,
      }),
    ]);
    const authority = mountTestSelectionAuthority({
      accountId: ME,
      localHostId: HOST,
      hosts: [
        { hostId: HOST, kind: "local", teamOwned: false, route: "relay" },
      ],
      readyComputers: [HOST],
    });
    authority.publishRegistry([HOST]);
    const held = Promise.withResolvers<never>();
    sends.deleteChat.mockReturnValueOnce(held.promise);
    await openConfirmation();
    const dialog = within(screen.getByRole("dialog"));
    const kept = dialog.getByText(/will be kept/).textContent;
    await userEvent
      .setup()
      .click(dialog.getByRole("button", { name: "Delete thread" }));
    await waitFor(() =>
      expect(
        dialog.getByTestId("confirm-action").getAttribute("aria-disabled"),
      ).toBe("true"),
    );
    act(() => {
      authority.publishRegistry([HOST, remote]);
    });
    expect(dialog.getByRole("button", { name: "Delete thread" })).toBeTruthy();
    expect(dialog.getByText(/will be kept/).textContent).toBe(kept);
    expect(dialog.getByRole("checkbox").getAttribute("aria-checked")).toBe(
      "false",
    );
    held.reject(new Error("Delete failed"));
    expect(
      await dialog.findByRole("button", { name: "Delete both" }),
    ).toBeTruthy();
    expect(dialog.getByText(/the worker "Release reviewer"/)).toBeTruthy();
    expect(dialog.queryByRole("checkbox")).toBeNull();
    expect(sends.deleteChat).toHaveBeenCalledExactlyOnceWith({
      epicId: EPIC_ID,
      chatId: LIVE,
      hostId: HOST,
    });
  });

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
