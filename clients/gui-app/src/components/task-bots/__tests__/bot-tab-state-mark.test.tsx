import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import type { StoreApi } from "zustand/vanilla";
import {
  TabItemIcon,
  TabStrip,
} from "@/components/epic-canvas/canvas/tab-strip";
import { BotTabStateDot } from "@/components/task-bots/bot-tab-state-dot";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import { BotTabStatesScope } from "@/components/task-bots/bot-tab-states-scope";
import {
  reportChatRemoteDeletionState,
  resetChatRemoteDeletionRegistryForTesting,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  BotTabStatesContext,
  createBotTabStatesStore,
  type BotTabMark,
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
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { UNREAD_NAME_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";

const EPIC = "bot-state-mark-test";
/** Draws of each tab's body, by tab instance: only the body asks for it. */
const tabBodyDraws = vi.hoisted(() => new Map<string, number>());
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
  unreadWorthReading: false,
};
const DOT_STATUS_BY_MARK: Readonly<Record<BotTabMark, string>> = {
  failed: "failure",
  reply: "interview",
  approval: "approval",
  working: "running",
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
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    ...actual,
    useTabActivation: (tabId: string, groupId: string, instanceId: string) => {
      tabBodyDraws.set(instanceId, (tabBodyDraws.get(instanceId) ?? 0) + 1);
      return actual.useTabActivation(tabId, groupId, instanceId);
    },
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: (input: {
    readonly scopes: ReadonlyArray<{
      readonly hostId: string;
      readonly chatIds: ReadonlyArray<string>;
    }>;
    readonly unaskedHostIds: ReadonlySet<string>;
  }) =>
    input.scopes.map((scope) => {
      const chats = failureAnswers.byHost.get(scope.hostId)?.chats ?? {};
      return {
        hostId: scope.hostId,
        chatIds: scope.chatIds,
        dead: false,
        reachable: true,
        asked: !input.unaskedHostIds.has(scope.hostId),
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
  useAuthStore.setState({ profile: null });
  disposeAllChatSessions();
  coolAllEpics();
  __resetAgentActivityStoreForTests();
  resetChatRemoteDeletionRegistryForTesting();
  unreachableHostIds.clear();
  failureAnswers.byHost.clear();
  tabBodyDraws.clear();
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  act(() => {
    useAppLocalNotificationsStore.getState().reset();
    useAppLocalNotificationsStore.getState().deactivateIdentity();
  });
});

function renderIcon(
  kind: "bot" | "thread" | "agent",
  state: "working" | "reply" | null,
  storeOverride: StoreApi<BotTabStates> | undefined,
  options: {
    readonly scope: boolean;
    readonly archived: boolean;
    readonly published: boolean;
    readonly indicators?: SurfaceNotificationIndicators;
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
    const [queryClient] = useState(
      () =>
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        }),
    );
    return (
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <NotificationIndicatorsContext
            value={createNotificationIndicatorsStore(
              options.indicators ?? { epics: {}, chats: {} },
            )}
          >
            {options.scope ? (
              <BotTabStatesContext value={store}>
                {props.children}
              </BotTabStatesContext>
            ) : (
              props.children
            )}
          </NotificationIndicatorsContext>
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
      {kind === "bot" && !options.published ? (
        <BotTabStateDot tile={liveTab} />
      ) : null}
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
    readonly indicators?: SurfaceNotificationIndicators;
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
          <NotificationIndicatorsContext
            value={createNotificationIndicatorsStore(
              options.indicators ?? { epics: {}, chats: {} },
            )}
          >
            <BotTabStatesScope epicId={EPIC}>
              {props.children}
            </BotTabStatesScope>
          </NotificationIndicatorsContext>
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
      {kind === "bot" ? <BotTabStateDot tile={tab} /> : null}
    </div>,
    { wrapper: Providers },
  );
}

describe("bot tab state marks", () => {
  it("an idle bot tab keeps its mascot box without a mark", () => {
    renderIcon("bot", null, undefined, {
      scope: true,
      archived: false,
      published: false,
    });
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("shows an unread reply as a named dot on a bot tab", () => {
    renderWithReader("bot", {
      indicators: {
        epics: {},
        chats: { chat: { ...FAILED, unreadFailure: false, unreadDone: true } },
      },
    });

    const dot = screen.getByTestId("bot-tab-state-dot");
    expect(dot.getAttribute("data-status-dot")).toBe("done");
    expect(screen.getByRole("status", { name: "Unread" })).not.toBeNull();
  });

  it.each(["thread", "agent"] as const)(
    "does not subscribe for %s tabs",
    (kind) => {
      const store = createBotTabStatesStore();
      const subscribe = vi.spyOn(store, "subscribe");
      renderIcon(kind, null, store, {
        scope: true,
        archived: false,
        published: false,
      });
      expect(
        screen.getByTestId(kind === "thread" ? "thread-mark" : "worker-mark"),
      ).not.toBeNull();
      expect(subscribe).not.toHaveBeenCalled();
    },
  );

  it("a published copy of the bot keeps its mascot box without a mark", () => {
    renderIcon("bot", "working", undefined, {
      scope: true,
      archived: false,
      published: true,
    });
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("an archived bot keeps its mascot box without a mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { archived: true });
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("a bot tab outside the state scope keeps its mascot box without a mark", () => {
    renderIcon("bot", "working", undefined, {
      scope: false,
      archived: false,
      published: false,
    });
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("a bot icon without its state dot still keeps the mascot", () => {
    const chat = chatProjection("chat", { chatKind: "bot" });
    warmEpic(EPIC, [chat]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    render(
      <EpicSessionContext.Provider value={handle}>
        <TaskChatTabIcon
          tab={{ chatId: "chat", ownerUserId: null, hostId: "host-a" }}
          thread={null}
          worker={<span />}
          fallback={<span />}
        />
      </EpicSessionContext.Provider>,
    );
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
  });

  it("a working, failed or waiting thread does not mark its parent bot's tab", () => {
    const botChat = chatProjection("bot", {
      chatKind: "bot",
      userId: "viewer-a",
    });
    const threadChat = chatProjection("thread", {
      chatKind: "thread",
      threadOf: "bot",
      userId: "viewer-a",
    });
    warmEpic(EPIC, [botChat, threadChat]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread"], turn: ["thread"] } },
      "local",
      "connected",
    );
    failureAnswers.byHost.set("host-a", {
      epics: {},
      chats: { thread: FAILED },
      complete: true,
    });
    holdChatSession({
      epicId: EPIC,
      chatId: "thread",
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval")],
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <BotTabStatesScope epicId={EPIC}>
            <TabItemIcon
              epicId={EPIC}
              tab={{
                id: "bot",
                instanceId: "bot-tab",
                type: "chat",
                name: "Bot",
                hostId: "host-a",
              }}
              titleGenerationPending={false}
              browserPresentation={null}
            />
          </BotTabStatesScope>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("bot-mascot-bot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("a working bot's tab wears the Working mark from the reader and clears it when its turn ends", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {});
    expect(
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");
    expect(screen.getByLabelText("Running")).not.toBeNull();
    act(() =>
      __setAgentActivityStateForTests(
        { [EPIC]: { working: [], turn: [] } },
        "local",
        "connected",
      ),
    );
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("a bot working only in the background has no mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: [] } },
      "local",
      "connected",
    );
    renderWithReader("bot", {});
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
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
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("failure");
    expect(screen.getByLabelText("Failed")).not.toBeNull();
  });

  it.each([
    [
      "interview",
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
        screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
      ).toBe(DOT_STATUS_BY_MARK[mark]);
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
    expect(screen.getByTestId("bot-mascot-chat")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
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
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");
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
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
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
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("failure");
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
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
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
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");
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
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
    void act(() => {
      authority.connectComputer("host-a");
    });
    expect(screen.getByTestId("bot-tab-state-dot")).not.toBeNull();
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
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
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
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("an unmounted untagged tab hides a row owned by another viewer", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { ownerUserId: "owner-b" });
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
  });

  it("known gap: an unmounted untagged tab shows the viewer's personal row even where it would mount a team chat of the same id", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", { ownerUserId: "viewer-a" });
    expect(screen.getByTestId("bot-tab-state-dot")).not.toBeNull();
  });

  it("keeps the working mark hidden across reconnect after not-owner until the host allows access", () => {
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
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");
    const session = __getChatSessionRegistryForTests().peek(
      EPIC,
      "chat",
      "host-a",
    );
    if (session === null) throw new Error("chat session was not registered");
    // While effectiveChatAccessVerdict is pending, stale `state.access` does not hide the mark.
    act(() =>
      session.store.setState({
        access: { role: "viewer", ownerUserId: "owner-b", canAct: false },
      }),
    );
    expect(
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");

    const epoch = session.store.getState().connectionEpoch;
    act(() =>
      session.store.setState({
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
        accessVerdictEpoch: epoch,
      }),
    );
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();

    act(() =>
      session.store.setState({
        connectionEpoch: epoch + 1,
      }),
    );
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();

    act(() =>
      session.store.setState({
        accessVerdict: { kind: "allowed" },
        accessVerdictEpoch: epoch + 1,
      }),
    );
    expect(
      screen.getByTestId("bot-tab-state-dot").getAttribute("data-status-dot"),
    ).toBe("running");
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
    expect(within(firstTab).getByTestId("bot-tab-state-dot")).not.toBeNull();
    expect(within(secondTab).getByTestId("bot-tab-state-dot")).not.toBeNull();
    act(() => reportChatRemoteDeletionState("first-instance", true));
    expect(within(firstTab).queryByTestId("bot-tab-state-dot")).toBeNull();
    expect(within(secondTab).getByTestId("bot-tab-state-dot")).not.toBeNull();
    act(() => reportChatRemoteDeletionState("first-instance", false));
    expect(within(firstTab).getByTestId("bot-tab-state-dot")).not.toBeNull();
  });

  it.each([
    { accessVerdict: { kind: "allowed" }, mark: "working" },
    {
      accessVerdict: { kind: "refused", code: "read-only-pool" },
      mark: null,
    },
    {
      accessVerdict: { kind: "refused", code: "not-owner" },
      mark: null,
    },
  ] as const)(
    "a bot turn has a mark only when its held session access verdict is allowed",
    ({ accessVerdict, mark }) => {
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
        accessVerdict,
      });
      renderWithReader("bot", {});
      if (mark === null) {
        expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
      } else {
        expect(
          screen
            .getByTestId("bot-tab-state-dot")
            .getAttribute("data-status-dot"),
        ).toBe(DOT_STATUS_BY_MARK[mark]);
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
    expect(screen.getByTestId("bot-tab-state-dot")).not.toBeNull();
    const tab: EpicCanvasTileRef = {
      id: "chat",
      instanceId: "chat-tab",
      type: "chat",
      name: "Chat title",
      hostId: "host-a",
    };
    const icon = () => (
      <>
        <TabItemIcon
          epicId={EPIC}
          tab={tab}
          titleGenerationPending={false}
          browserPresentation={null}
        />
        <BotTabStateDot tile={tab} />
      </>
    );
    await act(() => unreachableHostIds.add("host-a"));
    view.rerender(icon());
    expect(screen.queryByTestId("bot-tab-state-dot")).toBeNull();
    await act(() => unreachableHostIds.delete("host-a"));
    view.rerender(icon());
    expect(screen.getByTestId("bot-tab-state-dot")).not.toBeNull();
  });
});

describe("thread tab child worker rollup", () => {
  const DONE: HostNotificationsIndicatorState = {
    pendingFork: false,
    pendingApproval: false,
    pendingInterview: false,
    unreadFailure: false,
    unreadDone: true,
    unreadCount: 1,
    unreadWorthReading: true,
  };

  function renderThreadTabWithWorker(options: {
    readonly threadOwner?: string | null;
    readonly tileOwner?: string | null;
    readonly workerHostId?: string;
    readonly threadIndicator?: HostNotificationsIndicatorState;
    readonly botIndicator?: HostNotificationsIndicatorState;
  }) {
    const botChat = chatProjection("bot", {
      chatKind: "bot",
      userId: "viewer-a",
    });
    const threadChat = chatProjection("thread", {
      chatKind: "thread",
      threadOf: "bot",
      userId:
        options.threadOwner === undefined ? "viewer-a" : options.threadOwner,
    });
    const workerChat = chatProjection("worker", {
      chatKind: "agent",
      parentId: "thread",
      userId: "viewer-a",
      hostId: options.workerHostId ?? "host-a",
    });
    warmEpic(EPIC, [botChat, threadChat, workerChat]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC);
    if (handle === null) throw new Error("task was not opened");
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const chats = Object.fromEntries(
      Object.entries({
        thread: options.threadIndicator,
        bot: options.botIndicator,
      }).flatMap(([id, indicator]) =>
        indicator === undefined ? [] : [[id, indicator]],
      ),
    );
    const hostIndicators: SurfaceNotificationIndicators = {
      epics: {},
      chats,
      byOriginHostId: { "host-a": { epics: {}, chats } },
    };
    const threadTab: EpicCanvasTileRef = {
      id: "thread",
      instanceId: "thread-tab",
      type: "chat",
      name: "Thread",
      hostId: "host-a",
      ...(options.tileOwner === null || options.tileOwner === undefined
        ? {}
        : { ownerUserId: options.tileOwner }),
    };
    const botTab: EpicCanvasTileRef = {
      id: "bot",
      instanceId: "bot-tab",
      type: "chat",
      name: "Bot",
      hostId: "host-a",
    };
    const fileTab: EpicCanvasTileRef = {
      id: "file",
      instanceId: "file-tab",
      type: "workspace-file",
      name: "notes.md",
      hostId: "host-a",
      workspacePath: "/workspace",
      filePath: "notes.md",
    };
    const indicatorStore = createNotificationIndicatorsStore(hostIndicators);
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationIndicatorsContext value={indicatorStore}>
          <EpicSessionContext.Provider value={handle}>
            <BotTabStatesScope epicId={EPIC}>
              <DndContext>
                <TabStrip
                  epicId={EPIC}
                  tabId="bot-tab-state-test-view"
                  groupId="bot-tab-state-test-group"
                  tabs={[threadTab, botTab, fileTab]}
                  activeTabId={botTab.instanceId}
                  onSelectTab={() => undefined}
                  onCloseTab={() => undefined}
                  onPromotePreview={() => undefined}
                  onSplit={() => undefined}
                  onCloseGroup={() => undefined}
                  onOpenBlankTab={() => undefined}
                  canRenameTabs={false}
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
              </DndContext>
            </BotTabStatesScope>
          </EpicSessionContext.Provider>
        </NotificationIndicatorsContext>
      </QueryClientProvider>,
    );
    return indicatorStore;
  }

  /** Whether the element holding a tab's name is in the unread weight. */
  function nameBold(instanceId: string): boolean {
    const name = screen.getByTestId(`tab-title-${instanceId}`).lastElementChild;
    if (name === null) throw new Error(`${instanceId} has no name`);
    return name.classList.contains(UNREAD_NAME_CLASS);
  }

  function stripTab(name: "Thread" | "Bot"): HTMLElement {
    return screen.getByTestId(
      `tab-item-${name === "Thread" ? "thread" : "bot"}-tab`,
    );
  }

  it.each([
    {
      message: "a skippable message",
      botIndicator: { ...DONE, unreadWorthReading: false },
      all: true,
      worthReading: false,
    },
    {
      message: "a must-read message",
      botIndicator: DONE,
      all: true,
      worthReading: true,
    },
    {
      message: "a read message",
      botIndicator: { ...DONE, unreadDone: false, unreadCount: 0 },
      all: false,
      worthReading: false,
    },
  ])(
    "bolds and dots a bot's tab for $message as Highlight unread messages says, and no other tab's name",
    ({ botIndicator, all, worthReading }) => {
      renderThreadTabWithWorker({ botIndicator, threadIndicator: DONE });
      const bot = () => ({
        bold: nameBold("bot-tab"),
        dot:
          within(stripTab("Bot")).queryByRole("status", { name: "Unread" }) !==
          null,
      });
      const expectHighlight = (on: boolean) => {
        expect(bot()).toEqual({ bold: on, dot: on });
        expect([nameBold("thread-tab"), nameBold("file-tab")]).toEqual([
          false,
          false,
        ]);
      };
      const highlight = (highlightUnread: HighlightUnread) => {
        act(() => {
          const { arrangement, setArrangement } = useLayoutStore.getState();
          setArrangement({ ...arrangement, highlightUnread });
        });
      };

      expectHighlight(all);
      highlight("worth-reading");
      expectHighlight(worthReading);
      highlight("all");
      expectHighlight(all);
    },
  );

  it("draws no thread tab again for a reply that arrives in the thread", () => {
    const store = renderThreadTabWithWorker({});
    const drawn = tabBodyDraws.get("thread-tab");
    expect(drawn).toBeGreaterThan(0);
    const chats = { thread: DONE, bot: DONE };

    act(() => {
      store.setState({
        epics: {},
        chats,
        byOriginHostId: { "host-a": { epics: {}, chats } },
      });
    });

    expect(nameBold("bot-tab")).toBe(true);
    expect(tabBodyDraws.get("thread-tab")).toBe(drawn);
  });

  it("shows a running dot on an idle thread tab when its child worker runs a turn, and clears when done", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["worker"], turn: ["worker"] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({});
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId("chat-tab-state-activity-thread"),
    ).not.toBeNull();
    expect(
      within(threadSlot)
        .getByTestId("chat-tab-state-activity-thread")
        .getAttribute("data-status-dot"),
    ).toBe("running");
    expect(
      within(threadSlot).getByRole("status", { name: "Running" }),
    ).not.toBeNull();
    expect(within(threadSlot).getByTestId("thread-mark")).not.toBeNull();
    expect(
      within(stripTab("Bot")).queryByTestId("bot-tab-state-dot"),
    ).toBeNull();

    act(() =>
      __setAgentActivityStateForTests(
        { [EPIC]: { working: [], turn: [] } },
        "local",
        "connected",
      ),
    );
    expect(within(threadSlot).getByTestId("thread-mark")).not.toBeNull();
  });

  it("shows a background ring on an idle thread tab when its child worker only works in the background", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["worker"], turn: [] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({});
    expect(
      within(stripTab("Thread")).getByTestId(
        "chat-tab-state-background-activity-thread",
      ),
    ).not.toBeNull();
  });

  it("shows a needs-you dot on an idle thread tab when its child worker awaits approval", () => {
    holdChatSession({
      epicId: EPIC,
      chatId: "worker",
      connectionStatus: "open",
      pendingApprovals: [pendingApproval("approval")],
    });
    renderThreadTabWithWorker({});
    expect(
      within(stripTab("Thread")).getByTestId("chat-tab-state-approval-thread"),
    ).not.toBeNull();
    expect(
      within(stripTab("Thread")).getByRole("status", {
        name: "Needs you",
      }),
    ).not.toBeNull();
    expect(
      within(stripTab("Bot")).queryByTestId("bot-tab-state-dot"),
    ).toBeNull();
  });

  it("shows a failed dot on an idle or unread-done thread tab when its child worker fails, leaving the bot unmarked", () => {
    failureAnswers.byHost.set("host-a", {
      epics: {},
      chats: { worker: FAILED },
      complete: true,
    });
    renderThreadTabWithWorker({ threadIndicator: DONE });
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId("chat-tab-state-failure-thread"),
    ).not.toBeNull();
    expect(
      within(threadSlot)
        .getByTestId("chat-tab-state-failure-thread")
        .getAttribute("data-status-dot"),
    ).toBe("failure");
    expect(
      within(threadSlot).getByRole("status", { name: "Failed" }),
    ).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-done-thread"),
    ).toBeNull();
    expect(
      within(stripTab("Bot")).queryByTestId("bot-tab-state-dot"),
    ).toBeNull();
  });

  it("withholds both child worker rollup and the thread's own running and notification state when tagged for another owner", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread", "worker"], turn: ["thread", "worker"] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({
      threadOwner: "viewer-a",
      tileOwner: "owner-b",
      threadIndicator: FAILED,
    });
    const threadSlot = stripTab("Thread");
    expect(within(threadSlot).getByTestId("thread-mark")).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-activity-thread"),
    ).toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-failure-thread"),
    ).toBeNull();
  });

  it("withholds a running thread's own dot and notifications when its session is read-only", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread"], turn: ["thread"] } },
      "local",
      "connected",
    );
    holdChatSession({
      epicId: EPIC,
      chatId: "thread",
      connectionStatus: "open",
      pendingApprovals: [],
      accessVerdict: { kind: "refused", code: "read-only-pool" },
    });
    const session = __getChatSessionRegistryForTests().peek(
      EPIC,
      "thread",
      "host-a",
    );
    if (session === null) throw new Error("chat session was not registered");
    session.store.setState({
      access: { role: "viewer", ownerUserId: "viewer-a", canAct: false },
    });
    renderThreadTabWithWorker({ threadIndicator: DONE });
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-activity-thread"),
    ).toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-done-thread"),
    ).toBeNull();
    expect(within(threadSlot).getByRole("status")).not.toBeNull();
  });

  it("withholds a running thread's live dot when the tab took a remote deletion inline", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread"], turn: ["thread"] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({});
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId("chat-tab-state-activity-thread"),
    ).not.toBeNull();

    act(() => reportChatRemoteDeletionState("thread-tab", true));
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-activity-thread"),
    ).toBeNull();
    expect(within(threadSlot).getByTestId("thread-mark")).not.toBeNull();
  });

  it("keeps a session-backed thread on background even when awareness still reports a turn, and promotes to turn when a child worker runs", () => {
    holdChatSession({
      epicId: EPIC,
      chatId: "thread",
      connectionStatus: "open",
      pendingApprovals: [],
    });
    const session = __getChatSessionRegistryForTests().peek(
      EPIC,
      "thread",
      "host-a",
    );
    if (session === null) throw new Error("chat session was not registered");
    session.store.setState({
      runStatus: "running",
      turnInProgress: false,
      activeTurn: null,
      backgroundItems: [],
    });
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread"], turn: ["thread"] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({});
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId(
        "chat-tab-state-background-activity-thread",
      ),
    ).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-activity-thread"),
    ).toBeNull();

    act(() =>
      __setAgentActivityStateForTests(
        {
          [EPIC]: {
            working: ["thread", "worker"],
            turn: ["thread", "worker"],
          },
        },
        "local",
        "connected",
      ),
    );
    expect(
      within(threadSlot).getByTestId("chat-tab-state-activity-thread"),
    ).not.toBeNull();
  });

  it("keeps a child-worker failure visible while running even when the thread already has a terminal failure", () => {
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer-a");
      local.upsert({
        id: "thread-terminal-failure",
        originHostId: "host-a",
        updatedAt: 10,
        readAt: null,
        kind: "terminal.crashed",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC, chatId: "thread" },
        message: "Thread terminal crashed",
        detail: null,
      });
    });
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread", "worker"], turn: ["thread", "worker"] } },
      "local",
      "connected",
    );
    failureAnswers.byHost.set("host-a", {
      epics: {},
      chats: { worker: FAILED },
      complete: true,
    });
    renderThreadTabWithWorker({});
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId("chat-tab-state-failure-thread"),
    ).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-activity-thread"),
    ).toBeNull();
  });

  it("lets a running turn own the thread tab when only the thread itself has a terminal failure", () => {
    act(() => {
      const local = useAppLocalNotificationsStore.getState();
      local.activateIdentity("viewer-a");
      local.upsert({
        id: "thread-terminal-failure",
        originHostId: "host-a",
        updatedAt: 10,
        readAt: null,
        kind: "terminal.crashed",
        sourceRef: null,
        payload: { kind: "chat", epicId: EPIC, chatId: "thread" },
        message: "Thread terminal crashed",
        detail: null,
      });
    });
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["thread"], turn: ["thread"] } },
      "local",
      "connected",
    );
    renderThreadTabWithWorker({});
    const threadSlot = stripTab("Thread");
    expect(
      within(threadSlot).getByTestId("chat-tab-state-activity-thread"),
    ).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-failure-thread"),
    ).toBeNull();
  });

  it("does not mark a thread tab bound to host-a as failed when only a child worker on host-b failed", () => {
    failureAnswers.byHost.set("host-b", {
      epics: {},
      chats: { worker: FAILED },
      complete: true,
    });
    renderThreadTabWithWorker({ workerHostId: "host-b" });
    const threadSlot = stripTab("Thread");
    expect(within(threadSlot).getByTestId("thread-mark")).not.toBeNull();
    expect(
      within(threadSlot).queryByTestId("chat-tab-state-failure-thread"),
    ).toBeNull();
  });
});
