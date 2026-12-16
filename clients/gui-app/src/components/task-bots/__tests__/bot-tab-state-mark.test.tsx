import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import type { StoreApi } from "zustand/vanilla";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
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

afterEach(() => {
  cleanup();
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
    <TabItemIcon
      epicId={EPIC}
      tab={tab}
      titleGenerationPending={false}
      browserPresentation={null}
    />,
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
    ...(options.ownerUserId === undefined
      ? {}
      : { userId: options.ownerUserId }),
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
    ...(options.tileOwnerUserId == null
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
    <TabItemIcon
      epicId={EPIC}
      tab={tab}
      titleGenerationPending={false}
      browserPresentation={null}
    />,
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
    expect(screen.getByTestId("bot-tab-mascot")).not.toBeNull();
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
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
      expect(screen.queryByTestId("bot-tab-mascot")).toBeNull();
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

  it("a live tab tagged for the bot owner shows its mark", () => {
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
    if (chat === undefined) throw new Error("bot row was not projected");
    act(() =>
      handle.store.setState({
        chats: {
          ...chats,
          byId: { ...chats.byId, chat: { ...chat, userId: "owner-b" } },
        },
      }),
    );
    expect(handle.store.getState().chats.byId.chat?.userId).toBe("owner-b");
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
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
    expect(screen.getAllByTestId("bot-tab-state-mark")).toHaveLength(2);
    act(() => reportChatRemoteDeletionState("first-instance", true));
    expect(screen.getAllByTestId("bot-tab-state-mark")).toHaveLength(1);
    act(() => reportChatRemoteDeletionState("first-instance", false));
    expect(screen.getAllByTestId("bot-tab-state-mark")).toHaveLength(2);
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
      const session = holdChatSession({
        epicId: EPIC,
        chatId: "chat",
        connectionStatus: "open",
        pendingApprovals: [],
        readOnlyPool,
      });
      expect(session.store.getState().access).toBeNull();
      expect(session.readOnlyPool === true).toBe(readOnlyPool);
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

  it("a working bot loses its mark when its bound host becomes unreachable", () => {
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
    act(() => unreachableHostIds.add("host-a"));
    view.rerender(icon());
    expect(screen.queryByTestId("bot-tab-state-mark")).toBeNull();
    act(() => unreachableHostIds.delete("host-a"));
    view.rerender(icon());
    expect(screen.getByTestId("bot-tab-state-mark")).not.toBeNull();
  });
});
