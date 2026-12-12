import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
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
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The task menu's "Detailed view" for a thread started on its own: hidden
 * only while the thread's transcript has nothing in it, not while its
 * conversation draws nothing.
 */

const EPIC_ID = "epic-detailed-view-item";
const HOST_ID = "host-a";
const BOT_ID = "bot";
const THREAD_ID = "thread";

afterEach(() => {
  cleanup();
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
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, { chatKind: "bot", hostId: HOST_ID }),
    chatProjection(THREAD_ID, {
      chatKind: "thread",
      threadOf: BOT_ID,
      hostId: HOST_ID,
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
      chat={{ chatId: THREAD_ID, hostId: HOST_ID }}
      onSwitched={null}
    />,
    {
      wrapper: Menu,
    },
  );
}

function publish(messages: ReadonlyArray<ChatMessage>): void {
  act(() => {
    publishCourierThreadSummary(
      { hostId: HOST_ID, chatId: THREAD_ID },
      courierThreadSummary(messages, new Set(), true),
    );
  });
}

describe("the task menu's Detailed view for a thread started on its own", () => {
  it("is offered for a thread whose transcript the conversation draws none of", () => {
    const summary = courierThreadSummary(UNSENT_HISTORY, new Set(), true);
    expect(summary).toEqual({ count: 0, newest: null, hasHistory: true });

    renderItem();
    publish(UNSENT_HISTORY);
    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });

  it("is not offered for a thread with nothing in it yet", () => {
    renderItem();
    publish([]);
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

describe("the task menu's Detailed view for an old bot chat", () => {
  const OLD_BOT = "old-bot";

  function renderOldBot(oldHistory: ChatOldHistory): void {
    warmEpic(EPIC_ID, [
      chatProjection(OLD_BOT, {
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
              chat={{ chatId: OLD_BOT, hostId: HOST_ID }}
              onSwitched={null}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>,
    );
  }

  const UNFOLDED: ChatOldHistory = { version: 1, state: "unfolded" };

  it("is not offered while nothing has been sent since the update", () => {
    setCourierDetailedView(OLD_BOT, false);

    renderOldBot(UNFOLDED);

    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("offers the way back from Detailed view when the chat is kept in it", () => {
    setCourierDetailedView(OLD_BOT, true);

    renderOldBot(UNFOLDED);

    expect(
      screen.queryByRole("menuitem", { name: "Leave detailed view" }),
    ).not.toBeNull();
  });

  it("is offered once her first message has folded the old conversation", () => {
    setCourierDetailedView(OLD_BOT, false);

    renderOldBot({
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

describe("the task menu's Detailed view for a new bot", () => {
  const NEW_BOT = "new-bot";

  /** The session the bot's open tile holds, as the registry keeps it. */
  function openSession(): ChatSessionStoreHandle {
    return __getChatSessionRegistryForTests().acquire(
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
            close: () => undefined,
          }),
        }),
    );
  }

  function renderNewBot(): void {
    warmEpic(EPIC_ID, [
      chatProjection(NEW_BOT, {
        chatKind: "bot",
        hostId: HOST_ID,
        createdAt: 1,
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    render(
      <EpicSessionContext.Provider value={handle}>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DetailedViewMenuItem
              chat={{ chatId: NEW_BOT, hostId: HOST_ID }}
              onSwitched={null}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </EpicSessionContext.Provider>,
    );
  }

  it("is not offered while its loaded transcript is empty, and comes with the first message", () => {
    setCourierDetailedView(NEW_BOT, false);
    const session = openSession();
    act(() => {
      session.store.setState({ snapshotLoaded: true });
    });

    renderNewBot();
    expect(screen.queryByRole("menuitem")).toBeNull();

    act(() => {
      session.store.setState({
        messages: [
          messageSchema.parse({
            role: "user",
            messageId: "message-1",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Hello" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: 1,
            sessionAnchor: null,
          }),
        ],
      });
    });

    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });

  it("is offered before its transcript has loaded", () => {
    setCourierDetailedView(NEW_BOT, false);
    openSession();

    renderNewBot();

    expect(
      screen.queryByRole("menuitem", { name: "Detailed view" }),
    ).not.toBeNull();
  });
});
