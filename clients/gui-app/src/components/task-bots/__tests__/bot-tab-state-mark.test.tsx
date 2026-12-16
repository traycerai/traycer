import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "@testing-library/react";
import type { StoreApi } from "zustand/vanilla";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import { BotTabStatesScope } from "@/components/task-bots/bot-tab-state-mark";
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
const FAILED: HostNotificationsIndicatorState = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: true,
  unreadDone: false,
  unreadCount: 1,
};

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
      new Map([["chat", { mark: state, hostId: chat.hostId }]]),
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
        ownerUserId: "publisher",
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

function renderWithReader(kind: "bot" | "thread" | "agent", archived: boolean) {
  const chat: ChatProjection = chatProjection("chat", {
    chatKind: kind,
    ...(archived ? { archivedAt: 9 } : {}),
  });
  warmEpic(EPIC, [chat]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("task was not opened");
  const tab: EpicCanvasTileRef = {
    id: "chat",
    instanceId: "chat-tab",
    type: "chat",
    name: "Chat title",
    hostId: "host-a",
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

  it("a published bot tab has no mascot box", () => {
    renderIcon("bot", "working", undefined, {
      scope: true,
      archived: false,
      published: true,
    });
    expect(screen.queryByTestId("bot-tab-mascot")).toBeNull();
  });

  it("an archived bot keeps its mascot box without a mark", () => {
    __setAgentActivityStateForTests(
      { [EPIC]: { working: ["chat"], turn: ["chat"] } },
      "local",
      "connected",
    );
    renderWithReader("bot", true);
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
          botStateMark={false}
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
    renderWithReader("bot", false);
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
    renderWithReader("bot", false);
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
    renderWithReader("bot", false);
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
      renderWithReader("bot", false);
      expect(
        screen.getByTestId("bot-tab-state-mark").getAttribute("data-mark"),
      ).toBe(mark);
    },
  );
});
