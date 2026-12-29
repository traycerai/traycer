import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierThreadSummary } from "@/components/courier/courier-thread-summary";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getChatSessionRegistryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  createChatSessionStore,
  type ChatSessionState,
  type PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
  useCourierDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The phone drawer's "Detailed view" for a thread started on its own: hidden
 * only while the thread's transcript has nothing in it, not while its
 * conversation draws nothing.
 */

// The empty-bot rule reads the session the tile's own binding selected, which
// only the real chat tile records. The one tile here that has selected a
// session is the empty bot's.
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/registries/chat-session-registry")
    >();
  return {
    ...original,
    useTileSessionAddress: (instanceId: string) =>
      instanceId === "empty-bot-tile"
        ? { chatId: "empty-bot", tileInstanceId: instanceId }
        : original.useTileSessionAddress(instanceId),
  };
});

const EPIC_ID = "epic-detailed-view-item";
const HOST_ID = "host-a";
const BOT_ID = "bot";
const THREAD_ID = "thread";

afterEach(() => {
  cleanup();
  setCourierDetailedView(THREAD_ID, false);
  setDefaultDetailedView(false);
  disposeAllChatSessions();
  coolAllEpics();
});

/** Another agent's message into the thread, then the agent's own prose. */
const UNSENT_HISTORY: ReadonlyArray<ChatMessage> = [
  {
    ...makeMessage(0, "user"),
    content: "Look at the flaky test.",
    agentSenderInfo: {
      agentId: "agent-other",
      senderTitle: "Another agent",
      expectReply: false,
      responseId: null,
    },
  },
  {
    ...makeMessage(1, "assistant"),
    segments: [
      {
        id: "prose",
        kind: "text",
        markdown: "Looking at it now.",
        isStreaming: false,
      },
    ],
    completedAt: 2,
  },
];

function renderItem(): void {
  renderItemFor(THREAD_ID);
}

function renderItemFor(threadId: string): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      chatKind: "bot",
      hostId: HOST_ID,
      oldHistory: { version: 1, state: "new" },
    }),
    chatProjection(threadId, {
      chatKind: "thread",
      threadOf: BOT_ID,
      hostId: HOST_ID,
      oldHistory: { version: 1, state: "new" },
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Menu(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>{props.children}</DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>
    );
  }
  render(
    <DetailedViewMenuItem
      chat={{ chatId: threadId, hostId: HOST_ID, instanceId: "thread-tile" }}
      onSwitched={() => undefined}
    />,
    {
      wrapper: Menu,
    },
  );
}

function publish(messages: ReadonlyArray<ChatMessage>): void {
  publishTo(messages, THREAD_ID);
}

function publishTo(
  messages: ReadonlyArray<ChatMessage>,
  threadId: string,
): void {
  act(() => {
    publishCourierThreadSummary(
      { hostId: HOST_ID, chatId: threadId },
      courierThreadSummary(messages, new Set(), true),
    );
  });
}

function renderClassicItem(
  chatId: string,
  chatKind: "agent" | undefined,
): void {
  warmEpic(EPIC_ID, [
    chatProjection(chatId, {
      hostId: HOST_ID,
      oldHistory: { version: 1, state: "new" },
      ...(chatKind === undefined ? {} : { chatKind }),
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Menu(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>{props.children}</DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>
    );
  }
  render(
    <DetailedViewMenuItem
      chat={{ chatId, hostId: HOST_ID, instanceId: `${chatId}-tile` }}
      onSwitched={() => undefined}
    />,
    { wrapper: Menu },
  );
}

describe("the phone drawer's Detailed view for a thread started on its own", () => {
  it("is offered for a thread whose transcript the conversation draws none of", () => {
    const summary = courierThreadSummary(UNSENT_HISTORY, new Set(), true);
    expect(summary).toEqual({ count: 0, newest: null, hasHistory: true });

    renderItem();
    publish(UNSENT_HISTORY);
    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });

  it("heads the item with exactly one separator when drawn, and draws none for a thread that is offered nothing", () => {
    renderItem();
    publish([]);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);

    publish(UNSENT_HISTORY);

    const item = screen.getByRole("menuitem", { name: "Detailed view" });
    expect(screen.getAllByRole("separator")).toHaveLength(1);
    expect(item.previousElementSibling?.getAttribute("role")).toBe("separator");
  });

  it("is not offered for a thread with nothing in it yet", () => {
    renderItem();
    publish([]);
    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).toBeNull();
  });

  it("keeps the way out for a thread with nothing in it that is in Detailed view", () => {
    setCourierDetailedView(THREAD_ID, true);
    renderItem();
    publish([]);
    expect(
      screen.queryByRole("menuitem", { name: "Leave detailed view" }),
    ).not.toBeNull();
  });

  it("lets an empty thread leave the Detailed default without changing it", () => {
    const threadId = "never-switched-thread";
    setDefaultDetailedView(true);
    const defaultView = renderHook(() => useDefaultDetailedView());
    renderItemFor(threadId);
    publishTo([], threadId);

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Leave detailed view" }),
    );

    expect(defaultView.result.current).toBe(true);
    expect(
      screen.queryByRole("menuitem", { name: "Leave detailed view" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).toBeNull();
  });

  it("is offered for a thread with a send to the person", () => {
    renderItem();
    publish([
      { ...makeMessage(0, "user"), content: "Check it." },
      {
        ...makeMessage(1, "assistant"),
        segments: [
          {
            id: "send",
            kind: "tool",
            toolName: "mcp__traycer_a2a__traycer_send_message",
            inputSummary: null,
            inputDetail: null,
            taskTodoItems: null,
            error: null,
            agentMessageSend: {
              receiverAgentId: COURIER_PERSON_RECIPIENT,
              message: "Done.",
              responseId: "send-response",
              expectReply: false,
            },
            managedCommand: null,
            agentMessageReceipt: null,
            agentMessageDelivery: null,
            botSendReceipt: null,
            status: "completed",
            isStreaming: false,
            endState: null,
            stopped: false,
            progress: null,
            backgroundOutput: null,
            backgroundTask: false,
            imageResults: [],
            artifact: null,
            mcpApp: null,
            feedbackDraft: null,
            startedAt: 1,
            durationMs: null,
            parentId: null,
          },
        ],
        completedAt: 2,
      },
    ]);
    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });
});

describe("a non-courier chat's Detailed view menu item", () => {
  it.each([
    ["worker", "worker-no-menu", "agent"],
    ["chat with no stated kind", "kindless-no-menu", undefined],
  ] as const)(
    "is absent for a %s under the Detailed default",
    (_name, id, kind) => {
      setDefaultDetailedView(true);
      renderClassicItem(id, kind);
      expect(
        screen.queryByRole("menuitem", { name: "Detailed view" }),
      ).toBeNull();
      expect(
        screen.queryByRole("menuitem", { name: "Leave detailed view" }),
      ).toBeNull();
    },
  );
});

describe("the phone drawer's Detailed view for an old bot chat", () => {
  const OLD_BOT = "old-bot";

  function renderOldBot(chatId: string, oldHistory: ChatOldHistory): void {
    warmEpic(EPIC_ID, [
      chatProjection(chatId, {
        chatKind: "bot",
        hostId: HOST_ID,
        createdAt: 1,
        oldHistory,
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    render(
      <EpicSessionContext.Provider value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DetailedViewMenuItem
              chat={{
                chatId,
                hostId: HOST_ID,
                instanceId: "old-bot-tile",
              }}
              onSwitched={() => undefined}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>,
    );
  }

  const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };

  it("shows why the switch is disabled until the chat folds", () => {
    renderOldBot(OLD_BOT, UNFOLDED);
    const item = screen.getByRole("menuitem", {
      name: /Send a message to switch to Focused view/,
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("offers the way back from Detailed view when the chat is kept in it", () => {
    setCourierDetailedView(OLD_BOT, true);

    renderOldBot(OLD_BOT, UNFOLDED);

    expect(
      screen.queryByRole("menuitem", { name: "Leave detailed view" }),
    ).not.toBeNull();
  });

  it("is offered once her first message has folded the old conversation", () => {
    renderOldBot("old-bot-folded", {
      version: 1,
      state: "folded",
      messageId: "message-1",
      at: 1,
    });

    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });
});

describe("the phone drawer's Detailed view for a new bot", () => {
  const NEW_BOT = "new-bot";

  // The empty-transcript rule reads the session the tile's own binding
  // selected; the browser spec (`courier-old-chat-eye.spec.ts`) drives it with
  // the real chat tile. Here: what is not known for this tile is not empty.
  it("is offered for a tile that has selected no session, even where the chat's shared session is empty", () => {
    setCourierDetailedView(NEW_BOT, false);
    const session = __getChatSessionRegistryForTests().acquire(
      {
        epicId: EPIC_ID,
        chatId: NEW_BOT,
        hostId: HOST_ID,
        scopeKey: "detailed-view-item",
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: HOST_ID,
          epicId,
          chatId,
          userId: null,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        }),
    );
    act(() => {
      session.store.setState({ snapshotLoaded: true });
    });
    warmEpic(EPIC_ID, [
      chatProjection(NEW_BOT, {
        chatKind: "bot",
        hostId: HOST_ID,
        oldHistory: { version: 1, state: "new" },
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    render(
      <EpicSessionContext.Provider value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DetailedViewMenuItem
              chat={{
                chatId: NEW_BOT,
                hostId: HOST_ID,
                instanceId: "new-bot-tile",
              }}
              onSwitched={() => undefined}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>,
    );

    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });
});

describe("the phone drawer's Detailed view for an empty bot", () => {
  const EMPTY_BOT = "empty-bot";
  const INSTANCE = "empty-bot-tile";

  afterEach(() => {
    setCourierDetailedView(EMPTY_BOT, false);
    setDefaultDetailedView(false);
  });

  function Readers(): ReactNode {
    return (
      <>
        <span data-testid="chat-view">
          {useCourierDetailedView(EMPTY_BOT) ? "detailed" : "focused"}
        </span>
        <span data-testid="default">
          {useDefaultDetailedView() ? "detailed" : "focused"}
        </span>
      </>
    );
  }

  /** The tile's session has loaded, holding `held` besides. */
  function renderEmptyBot(held: Partial<ChatSessionState>): void {
    const session = __getChatSessionRegistryForTests().acquire(
      {
        epicId: EPIC_ID,
        chatId: EMPTY_BOT,
        hostId: HOST_ID,
        scopeKey: "empty-bot-tile",
        tileInstanceId: INSTANCE,
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: HOST_ID,
          epicId,
          chatId,
          userId: null,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        }),
    );
    act(() => {
      session.store.setState({ snapshotLoaded: true, ...held });
    });
    warmEpic(EPIC_ID, [
      chatProjection(EMPTY_BOT, {
        chatKind: "bot",
        hostId: HOST_ID,
        oldHistory: { version: 1, state: "new" },
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    render(
      <EpicSessionContext.Provider value={handle}>
        <Readers />
        <DropdownMenu open>
          <DropdownMenuContent>
            <DetailedViewMenuItem
              chat={{
                chatId: EMPTY_BOT,
                hostId: HOST_ID,
                instanceId: INSTANCE,
              }}
              onSwitched={() => undefined}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>,
    );
  }

  it("is offered once the tile's session has loaded with nothing in it, and picking it sets the default too", () => {
    renderEmptyBot({});

    fireEvent.click(screen.getByRole("menuitem", { name: "Detailed view" }));

    expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
    expect(screen.getByTestId("default").textContent).toBe("detailed");
  });

  it("switches only that chat, and leaves the default, once a first message is on its way with no row stored yet", () => {
    renderEmptyBot({ pendingUserMessages: [pendingUserMessage()] });

    fireEvent.click(screen.getByRole("menuitem", { name: "Detailed view" }));

    expect(screen.getByTestId("chat-view").textContent).toBe("detailed");
    expect(screen.getByTestId("default").textContent).toBe("focused");
  });
});

const PENDING_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

/** A first message the host has not recorded yet. */
function pendingUserMessage(): PendingUserMessage {
  return {
    clientActionId: "action-1",
    messageId: "message-1",
    content: PENDING_CONTENT,
    attachments: [],
    sender: { type: "user", userId: "owner-1" },
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "codex-test",
      permissionMode: "supervised",
      reasoningEffort: "medium",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    },
    timestamp: 4,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    restore: { content: PENDING_CONTENT, browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}
