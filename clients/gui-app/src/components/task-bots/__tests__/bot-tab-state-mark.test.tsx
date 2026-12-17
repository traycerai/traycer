import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import type { StoreApi } from "zustand/vanilla";
import {
  TabItemIcon,
  TabStrip,
} from "@/components/epic-canvas/canvas/tab-strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import { BotTabStatesScope } from "@/components/task-bots/bot-tab-states-scope";
import {
  reportChatRemoteDeletionState,
  resetChatRemoteDeletionRegistryForTesting,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import {
  BotTabStatesContext,
  createBotTabStatesStore,
  type BotTabStates,
} from "@/components/task-bots/bot-tab-state";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type {
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mountLiveSurface,
  readyHost,
} from "@/lib/chats/__tests__/mounted-surface-fixtures";
import {
  disposeAllChatSessions,
  __getChatSessionRegistryForTests,
} from "@/lib/registries/chat-session-registry";
import {
  holdChatSession,
  pendingApproval,
} from "@/stores/chats/test-support/held-chat-session";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";

const EPIC = "bot-state-mark-test";
const failureAnswers = vi.hoisted(() => ({
  byHost: new Map<string, HostNotificationsIndicatorStateResponse>(),
}));
const unreachableHostIds = vi.hoisted(() => new Set<string>());
const FAILED: HostNotificationsIndicatorState = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: true,
  unreadDone: false,
  unreadCount: 1,
};

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/agent/use-host-reachability")
    >();
  return {
    ...actual,
    useHostReachability: (hostId: string) => ({
      status: unreachableHostIds.has(hostId) ? "unreachable" : "reachable",
      hostLabel: actual.UNNAMED_HOST_LABEL,
      unavailability: null,
      basis: "directory",
      hostKind: "unknown",
    }),
  };
});

// A tab resolves its bound host's client for renames; these tests render
// outside a <HostRuntimeProvider>.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
  }) =>
    input.scopes.map((scope) => {
      const chats = failureAnswers.byHost.get(scope.hostId)?.chats ?? {};
      return {
        hostId: scope.hostId,
        chatIds: scope.chatIds,
        dead: false,
        reachable: true,
        data: {
          epics: {},
          chats: Object.fromEntries(
            scope.chatIds.flatMap((chatId) =>
              Object.hasOwn(chats, chatId) ? [[chatId, chats[chatId]]] : [],
            ),
          ),
          complete: true,
        },
        hasAnswer: true,
        isPending: false,
        error: null,
      };
    }),
}));
vi.mock(
  "@/hooks/notifications/use-host-notification-indicators-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/notifications/use-host-notification-indicators-query")
    >()),
    useHostNotificationIndicators: (args: {
      readonly hostId: string | null;
    }) => ({
      data: failureAnswers.byHost.get(args.hostId ?? "") ?? {
        epics: {},
        chats: {},
        complete: true,
      },
      hasAnswer: true,
      isPending: false,
      isFetching: false,
      error: null,
      refetch: () => Promise.resolve(),
      hostId: args.hostId,
    }),
  }),
);

beforeEach(() => {
  useAuthStore.setState({
    profile: {
      userId: "viewer-a",
      userName: "Viewer A",
      email: "viewer-a@example.test",
    },
  });
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useAuthStore.setState({ profile: null });
  disposeAllChatSessions();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  resetChatRemoteDeletionRegistryForTesting();
  unreachableHostIds.clear();
  failureAnswers.byHost.clear();
});

function renderIcon(
  kind: "bot" | "thread" | "agent",
  state: "working" | "reply" | null,
  storeOverride: StoreApi<BotTabStates> | undefined,
  options: {
    readonly scope: boolean;
    readonly archived: boolean;
    readonly published: boolean;
  },
) {
  const chat: ChatProjection = chatProjection("chat", {
    chatKind: kind,
    ...(options.published ? { userId: "publisher" } : {}),
    ...(options.archived ? { archivedAt: 9 } : {}),
    ...(kind === "thread" ? { threadOf: "parent" } : {}),
    ...(kind === "agent" ? { parentId: "parent" } : {}),
  });
  warmEpic(EPIC, [chat]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("task was not opened");
  const store = storeOverride ?? createBotTabStatesStore();
  if (state !== null)
    store.setState(
      new Map([
        [
          "chat",
          { mark: state, hostId: chat.hostId, ownerUserId: chat.userId },
        ],
      ]),
      true,
    );
  const liveTab: EpicCanvasTileRef = {
    id: "chat",
    instanceId: "chat-tab",
    type: "chat",
    name: "Chat title",
    hostId: "host-a",
  };
  const tab: EpicCanvasTileRef = options.published
    ? makePublishedChatTileRef({
        taskId: EPIC,
        chatId: "chat",
        ownerUserId: chat.userId ?? "publisher",
        ownerHostId: "host-a",
        name: "Chat title",
        hostId: "host-a",
      })
    : liveTab;
  function Providers(props: { children: ReactNode }): ReactNode {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          {options.scope ? (
            <BotTabStatesContext value={store}>
              {props.children}
            </BotTabStatesContext>
          ) : (
            props.children
          )}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }
  render(
    <div data-testid={`tab-${tab.instanceId}`}>
      <TabItemIcon
        epicId={EPIC}
        tab={tab}
        titleGenerationPending={false}
        browserPresentation={null}
      />
    </div>,
    { wrapper: Providers },
  );
}

function renderWithReader(
  kind: "bot" | "thread" | "agent",
  options: {
    readonly archived?: boolean;
    readonly ownerUserId?: string | null;
    readonly tileOwnerUserId?: string | null;
    readonly instanceId?: string;
  },
) {
  const chat: ChatProjection = chatProjection("chat", {
    chatKind: kind,
    ...(options.archived ? { archivedAt: 9 } : {}),
    userId:
      options.ownerUserId === undefined ? "viewer-a" : options.ownerUserId,
  });
  warmEpic(EPIC, [chat]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("task was not opened");
  const tab: EpicCanvasTileRef = {
    id: "chat",
    instanceId: options.instanceId ?? "chat-tab",
    type: "chat",
    name: "Chat title",
    hostId: "host-a",
    ...(options.tileOwnerUserId === null ||
    options.tileOwnerUserId === undefined
      ? {}
      : { ownerUserId: options.tileOwnerUserId }),
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Providers(props: { children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <BotTabStatesScope epicId={EPIC}>{props.children}</BotTabStatesScope>
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    );
  }
  return render(
    <div data-testid={`tab-${tab.instanceId}`}>
      <TabItemIcon
        epicId={EPIC}
        tab={tab}
        titleGenerationPending={false}
        browserPresentation={null}
      />
    </div>,
    { wrapper: Providers },
  );
}

const VIEW_TAB_ID = "bot-tab-state-view-tab";
const GROUP_ID = "bot-tab-state-group";

/**
 * A task of `chats` whose real canvas tab strip draws a tab for each of
 * `tileIds`, under the real reader the task canvas mounts around its strips.
 */
function renderTaskTabs(
  chats: ReadonlyArray<ChatProjection>,
  tileIds: ReadonlyArray<string>,
) {
  warmEpic(EPIC, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("task was not opened");
  const tabs: ReadonlyArray<EpicCanvasTileRef> = tileIds.map((id) => ({
    id,
    instanceId: `${id}-tab`,
    type: "chat",
    name: "Chat title",
    hostId: "host-a",
  }));
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC, name: "Task" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        activePaneId: GROUP_ID,
        root: {
          kind: "pane",
          id: GROUP_ID,
          tabInstanceIds: tabs.map((tab) => tab.instanceId),
          activeTabId: tabs[0].instanceId,
          previewTabId: null,
          activationHistory: [tabs[0].instanceId],
        },
        tilesByInstanceId: Object.fromEntries(
          tabs.map((tab) => [tab.instanceId, tab]),
        ),
        sizesByGroupId: {},
      },
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <EpicSessionContext.Provider value={handle}>
          <BotTabStatesScope epicId={EPIC}>
            <TabStrip
              epicId={EPIC}
              tabId={VIEW_TAB_ID}
              groupId={GROUP_ID}
              tabs={tabs}
              activeTabId={tabs[0].instanceId}
              onSelectTab={() => undefined}
              onCloseTab={() => undefined}
              onPromotePreview={() => undefined}
              onSplit={() => undefined}
              onCloseGroup={() => undefined}
              onOpenBlankTab={() => undefined}
              canRenameTabs
              menuHandlers={{
                onClose: () => undefined,
                onCloseOthers: () => undefined,
                onCloseRight: () => undefined,
                onCloseAll: () => undefined,
                onSplit: () => undefined,
                onRevealInSidebar: () => undefined,
                onRename: () => undefined,
              }}
            />
          </BotTabStatesScope>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const BOT_CHAT = chatProjection("bot", {
  chatKind: "bot",
  title: "Bot",
  userId: "viewer-a",
});

/** A thread of {@link BOT_CHAT}, written in unless `title` is empty. */
function threadChat(id: string, title: string): ChatProjection {
  return chatProjection(id, {
    chatKind: "thread",
    threadOf: "bot",
    title,
    userId: "viewer-a",
  });
}

describe("bot tab state marks", () => {
  it("an idle bot tab keeps its mascot box without a mark", () => {
    renderIcon("bot", null, undefined, {
      scope: true,
      archived: false,
      published: false,
    });
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });
  it("subscribes for a thread tab, which wears its glyph box", () => {
    const store = createBotTabStatesStore();
    const subscribe = vi.spyOn(store, "subscribe");
    renderIcon("thread", null, store, {
      scope: true,
      archived: false,
      published: false,
    });
    expect(screen.getByTestId("thread-tab-glyph")).not.toBeNull();
    expect(subscribe).toHaveBeenCalled();
  });

  it("does not subscribe for an agent tab", () => {
    const store = createBotTabStatesStore();
    const subscribe = vi.spyOn(store, "subscribe");
    renderIcon("agent", null, store, {
      scope: true,
      archived: false,
      published: false,
    });
    expect(screen.queryByTestId("thread-tab-glyph")).toBeNull();
    expect(screen.queryByTestId("bot-tab-mascot")).toBeNull();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("a published copy of the bot keeps its mascot box without a mark", () => {
    renderIcon("bot", "working", undefined, {
      scope: true,
      archived: false,
      published: true,
    });
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("an archived bot keeps its mascot box without a mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { archived: true });
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("a bot tab outside the state scope keeps its mascot box without a mark", () => {
    renderIcon("bot", "working", undefined, {
      scope: false,
      archived: false,
      published: false,
    });
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("a bot icon with state marks disabled has no mascot box", () => {
    const chat = chatProjection("chat", { chatKind: "bot" });
    warmEpic(EPIC, [chat]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    render(
      <EpicSessionContext.Provider value={handle}>
        <TaskChatTabIcon
          tab={{ chatId: "chat", ownerUserId: null, hostId: "host-a" }}
          worker={<span />}
          fallback={<span />}
          botStateTile={null}
        />
      </EpicSessionContext.Provider>,
    );
    expect(screen.queryByTestId("bot-tab-mascot")).toBeNull();
  });

  it("a working bot's tab wears the Working mark from the reader and clears it when its turn ends", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {});
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("working");
    expect(screen.getByLabelText("Working")).not.toBeNull();
    act(() =>
      __setAgentActivityStateForTests(
        { [EPIC]: { working: [], turn: [] } },
        "local",
        "connected",
      ),
    );
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("a bot working only in the background has no mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: [] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {});
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("an unread failed turn outranks a working bot's activity", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    failureAnswers.byHost.set("host-a", {
      epics: {},
      chats: { chat: FAILED },
      complete: true,
    });
    renderWithReader("bot", {});
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("failed");
    expect(screen.getByLabelText("Failed")).not.toBeNull();
  });

  it.each([
    [
      "reply",
      { pendingInterviews: [{ blockId: "question", requestedAt: 1 }] },
      "reply",
    ],
    [
      "approval",
      { pendingApprovals: [pendingApproval("approval")] },
      "approval",
    ],
    [
      "secret",
      {
        pendingRequests: [
          {
            id: "secret-request",
            blockId: "secret-block",
            responders: "owner",
            settlement: null,
            kind: "secret",
            payload: { name: "TOKEN" },
          },
        ],
      },
      "approval",
    ],
  ] as const)(
    "a bot waiting on a %s prompt wears its state mark",
    (_reason, patch, mark) => {
      holdChatSession({
        epicId: EPIC,
        chatId: "chat",
        connectionStatus: "open",
        pendingApprovals: [],
      });
      const session = __getChatSessionRegistryForTests().peek(
        EPIC,
        "chat",
        "host-a",
      );
      if (session === null) throw new Error("chat session was not registered");
      session.store.setState(patch);
      renderWithReader("bot", {});
      expect(
        screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
      ).toBe(mark);
    },
  );

  it("a live tab tagged for another owner keeps the bot mascot without its mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {
      ownerUserId: "owner-a",
      tileOwnerUserId: "owner-b",
    });
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("a bot owner change removes the existing mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {
      ownerUserId: "owner-a",
      tileOwnerUserId: "owner-a",
    });
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("working");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    const chats = handle.store.getState().chats;
    const chat = chats.byId.chat;
    act(() =>
      handle.store.setState({
        chats: {
          ...chats,
          byId: { ...chats.byId, chat: { ...chat, userId: "owner-b" } },
        },
      }),
    );
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("a mounted team owner hides a personal failure and stays hidden when the row changes to personal", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    failureAnswers.byHost.set("host-a", {
      epics: {},
      chats: { chat: FAILED },
      complete: true,
    });
    const surface = mountLiveSurface({
      epicId: EPIC,
      chatId: "chat",
      hostId: "host-a",
      instanceId: "chat-tab",
      ownerTag: undefined,
      shownOwnerUserId: "team-owner",
      viewerUserId: "viewer-a",
    });
    renderWithReader("bot", { ownerUserId: "team-owner" });
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("failed");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    const chats = handle.store.getState().chats;
    const chat = chats.byId.chat;
    act(() =>
      handle.store.setState({
        chats: {
          ...chats,
          byId: { ...chats.byId, chat: { ...chat, userId: "viewer-a" } },
        },
      }),
    );
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
    surface.unmount();
  });

  it("a tagged legacy bot follows the matching mounted owner", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    const surface = mountLiveSurface({
      epicId: EPIC,
      chatId: "chat",
      hostId: "host-a",
      instanceId: "chat-tab",
      ownerTag: "owner-a",
      shownOwnerUserId: "owner-a",
      viewerUserId: "viewer-a",
    });
    renderWithReader("bot", {
      ownerUserId: null,
      tileOwnerUserId: "owner-a",
    });
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("working");
    surface.unmount();
  });

  it("a mounted surface without an established owner waits until its host is ready", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    const authority = readyHost("host-a");
    authority.goCold("host-a");
    const surface = mountLiveSurface({
      epicId: EPIC,
      chatId: "chat",
      hostId: "host-a",
      instanceId: "chat-tab",
      ownerTag: "owner-a",
      shownOwnerUserId: "owner-a",
      viewerUserId: "viewer-a",
    });
    renderWithReader("bot", {
      ownerUserId: "owner-a",
      tileOwnerUserId: "owner-a",
    });
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
    void act(() => {
      authority.connectComputer("host-a");
    });
    expect(screen.getByTestId("bot-tab-state-mark")).not.toBeNull();
    surface.unmount();
  });

  it("an unmounted tagged tab shows a mark only for its known row owner", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {
      ownerUserId: "owner-a",
      tileOwnerUserId: "owner-b",
    });
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("an unmounted tagged tab does not identify a legacy row without an owner", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {
      ownerUserId: null,
      tileOwnerUserId: "owner-a",
    });
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("an unmounted untagged tab hides a row owned by another viewer", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { ownerUserId: "owner-b" });
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
  });

  it("known gap: an unmounted untagged tab shows the viewer's personal row even where it would mount a team chat of the same id", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { ownerUserId: "viewer-a" });
    expect(screen.getByTestId("bot-tab-state-mark")).not.toBeNull();
  });

  it("a known viewer session hides a working bot mark and owner access restores it", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    holdChatSession({
      epicId: EPIC,
      chatId: "chat",
      connectionStatus: "open",
      pendingApprovals: [],
    });
    renderWithReader("bot", {});
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("working");
    const session = __getChatSessionRegistryForTests().peek(
      EPIC,
      "chat",
      "host-a",
    );
    if (session === null) throw new Error("chat session was not registered");
    act(() =>
      session.store.setState({
        access: { role: "viewer", ownerUserId: "owner-b", canAct: false },
      }),
    );
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
    act(() =>
      session.store.setState({
        access: { role: "owner", ownerUserId: "owner-a", canAct: true },
      }),
    );
    expect(
      screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
    ).toBe("working");
  });

  it("a takeover hides only the affected live tile mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { instanceId: "first-instance" });
    renderWithReader("bot", { instanceId: "second-instance" });
    const firstTab = screen.getByTestId("tab-first-instance");
    const secondTab = screen.getByTestId("tab-second-instance");
    expect(within(firstTab).getByTestId("bot-tab-state-mark")).not.toBeNull();
    expect(within(secondTab).getByTestId("bot-tab-state-mark")).not.toBeNull();
    act(() => reportChatRemoteDeletionState("first-instance", true));
    expect(within(firstTab).queryByTestId("bot-tab-state-mark")).toBeNull();
    expect(within(secondTab).getByTestId("bot-tab-state-mark")).not.toBeNull();
    act(() => reportChatRemoteDeletionState("first-instance", false));
    expect(within(firstTab).getByTestId("bot-tab-state-mark")).not.toBeNull();
  });

  it.each([
    { readOnlyPool: false, mark: "working" },
    { readOnlyPool: true, mark: null },
  ] as const)(
    "a bot turn has a mark only when its held session is writable",
    ({ readOnlyPool, mark }) => {
      __setAgentActivityStateForTests(
        { [EPIC]: { working: ["chat"], turn: ["chat"] } },
        "local",
        "connected",
      );
      holdChatSession({
        epicId: EPIC,
        chatId: "chat",
        connectionStatus: "open",
        pendingApprovals: [],
        readOnlyPool,
      });
      renderWithReader("bot", {});
      if (mark === null) {
        expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
      } else {
        expect(
          screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
        ).toBe(mark);
      }
    },
  );

  it("a working bot loses its mark when its bound host becomes unreachable", async () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    const view = renderWithReader("bot", {});
    expect(screen.getByTestId("bot-tab-state-mark")).not.toBeNull();
    const icon = () => (
      <TabItemIcon
        epicId={EPIC}
        tab={{
          id: "chat",
          instanceId: "chat-tab",
          type: "chat",
          name: "Chat title",
          hostId: "host-a",
        }}
        titleGenerationPending={false}
        browserPresentation={null}
      />
    );
    await act(() => unreachableHostIds.add("host-a"));
    view.rerender(icon());
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
    await act(() => unreachableHostIds.delete("host-a"));
    view.rerender(icon());
    expect(screen.getByTestId("bot-tab-state-mark")).not.toBeNull();
  });
  describe("a thread's tab and its bot's tab", () => {
    const THREAD = "thread";

    function markOf(tabId: string): HTMLElement | null {
      return within(screen.getByTestId(`tab-item-${tabId}-tab`)).queryByTestId(
        "bot-tab-state-mark",
      );
    }

    it("marks a thread's tab for a worker of its own that works, and not its bot's", () => {
      __setAgentActivityStateForTests(
        { [EPIC]: { working: ["worker"], turn: ["worker"] } },
        "local",
        "connected",
      );
      renderTaskTabs(
        [
          BOT_CHAT,
          threadChat(THREAD, "Why"),
          chatProjection("worker", {
            chatKind: "agent",
            parentId: THREAD,
            userId: "viewer-a",
          }),
        ],
        ["bot", THREAD],
      );

      expect(markOf("bot")).toBeNull();
      expect(markOf(THREAD)?.getAttribute("data-mark")).toBe("working");
    });

    it.each([
      ["Failed", "failed"],
      ["Needs you", "reply"],
      ["Working", "working"],
    ] as const)(
      "a thread's tab wears %s as a bot's tab does, over a 14px glyph box",
      (label, mark) => {
        if (mark === "failed") {
          failureAnswers.byHost.set("host-a", {
            epics: {},
            chats: { [THREAD]: FAILED },
            complete: true,
          });
        } else if (mark === "working") {
          __setAgentActivityStateForTests(
            { [EPIC]: { working: [THREAD], turn: [THREAD] } },
            "local",
            "connected",
          );
        } else {
          holdChatSession({
            epicId: EPIC,
            chatId: THREAD,
            connectionStatus: "open",
            pendingApprovals: [],
          });
          const session = __getChatSessionRegistryForTests().peek(
            EPIC,
            THREAD,
            "host-a",
          );
          if (session === null) throw new Error("no chat session");
          session.store.setState({
            pendingInterviews: [{ blockId: "question", requestedAt: 1 }],
          });
        }
        renderTaskTabs([BOT_CHAT, threadChat(THREAD, "Why")], ["bot", THREAD]);

        expect(markOf("bot")).toBeNull();
        expect(markOf(THREAD)?.getAttribute("data-mark")).toBe(mark);
        expect(
          within(screen.getByTestId(`tab-item-${THREAD}-tab`)).getByLabelText(
            label,
          ),
        ).not.toBeNull();
        expect(screen.getByTestId("thread-tab-glyph").className).toContain(
          "size-3.5",
        );
      },
    );

    it("gives a thread that only waits in the background, or rests, no mark", () => {
      __setAgentActivityStateForTests(
        { [EPIC]: { working: [THREAD], turn: [] } },
        "local",
        "connected",
      );
      renderTaskTabs(
        [BOT_CHAT, threadChat(THREAD, "Why"), threadChat("resting", "Rest")],
        [THREAD, "resting"],
      );

      expect(markOf(THREAD)).toBeNull();
      expect(markOf("resting")).toBeNull();
      expect(screen.getAllByTestId("thread-tab-glyph")).toHaveLength(2);
    });

    it("marks an untitled thread's tab Working in its first turn", () => {
      __setAgentActivityStateForTests(
        { [EPIC]: { working: [THREAD], turn: [THREAD] } },
        "local",
        "connected",
      );
      renderTaskTabs([BOT_CHAT, threadChat(THREAD, "")], [THREAD]);

      expect(markOf(THREAD)?.getAttribute("data-mark")).toBe("working");
    });
  });
});
