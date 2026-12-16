import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import type {
  ChatRequestStamp,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  requestAnswerPlacements,
  withoutHiddenRequestAnswers,
} from "@/components/chat/segments/request-answer-links";
import { readCourierReply } from "@/stores/courier/courier-reply-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  choiceField,
  OWNER_ACCESS,
  openRequestSession,
  plainOption,
  questionInput,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const NOW = 1_700_000_000_000;
const THREAD_ID = "answer-thread";
const SCOPE: CourierChatScope = {
  taskId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  botChatId: REQUEST_IDS.chatId,
  botName: "Helper",
  botTitle: null,
  canCreateThread: true,
};
const QUESTION = questionInput("Currency", [
  choiceField("currency", {
    label: "Currency",
    pick: null,
    options: [plainOption("usd", "US dollars")],
  }),
]);
const USD_ANSWER = settlement({
  answers: [{ fieldId: "currency", value: { optionIds: ["usd"], text: null } }],
});
const ANSWERED_STAMP = stampOf("q1", QUESTION, USD_ANSWER);
const threadCalls = vi.hoisted(() => ({ createBotThread: vi.fn() }));
const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/bots-in-tasks/start-thread", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/start-thread")
  >()),
  createBotThread: threadCalls.createBotThread,
}));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  warmEpic(REQUEST_IDS.epicId, [
    chatProjection(REQUEST_IDS.chatId, {
      title: SCOPE.botName,
      userId: "viewer",
      hostId: SCOPE.hostId,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer action task did not open");
  handleHostIds.set(handle, SCOPE.hostId);
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  seatRequests(session, OWNER_ACCESS, []);
  threadCalls.createBotThread.mockClear();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

function withScope(children: ReactNode, courier: boolean): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
  if (handle === null) throw new Error("The answer action task is not open");
  return (
    <TooltipProvider>
      <EpicSessionContext value={handle}>
        <CourierChatScopeContext value={SCOPE}>
          <CourierSkinContext value={courier}>{children}</CourierSkinContext>
        </CourierChatScopeContext>
      </EpicSessionContext>
    </TooltipProvider>
  );
}

function seatAskingBlock(stamp: ChatRequestStamp): void {
  const message: OpenMessage = {
    role: "assistant",
    messageId: "turn-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Helper",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "approval",
        blockId: "ask-block",
        status: "completed",
        timestamp: NOW,
        toolName: "bash",
        description: null,
        inputSummary: null,
        inputDetail: null,
        decision: null,
        request: stamp,
      },
    ],
    startedAt: NOW,
    timestamp: NOW,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
  session.handle.store.setState({ messages: [message] });
}

function row(id: string, role: ChatMessage["role"]): ChatMessage {
  return {
    id,
    role,
    content: "agent-only words",
    segments: [],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: NOW,
    sentAt: NOW + 10,
    completedAt: null,
    stopped: null,
    persistentMessageId: id,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo:
      role === "user"
        ? {
            agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
            senderTitle: null,
            expectReply: false,
            responseId: null,
          }
        : null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}

function answerRow(id: string): ChatMessage {
  return row(`request-answer:${id}`, "user");
}

function askingRow(id: string, settled: ChatRequestSettlement): ChatMessage {
  return {
    ...row(`asking-${id}`, "assistant"),
    segments: [
      {
        id: `segment-${id}`,
        kind: "approval",
        toolName: "bash",
        description: null,
        inputSummary: null,
        inputDetail: null,
        decision: null,
        request: stampOf(id, QUESTION, settled),
      },
    ],
  };
}

function renderAnswer(id: string, courier: boolean): void {
  render(
    withScope(
      <UserMessageBody actions={null} message={answerRow(id)} />,
      courier,
    ),
  );
}

describe("question answer bubble actions", () => {
  it("offers Reply, Create thread and Copy text without edit, reaction or details", () => {
    seatAskingBlock(ANSWERED_STAMP);
    renderAnswer("q1", true);

    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create thread" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy text" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "React" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Message details" }),
    ).toBeNull();
  });

  it("arms a reply with the answer words and answer message quote", () => {
    seatAskingBlock(ANSWERED_STAMP);
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    expect(
      readCourierReply({ hostId: "host-a", chatId: REQUEST_IDS.chatId }),
    ).toEqual({
      author: "You",
      text: "US dollars",
      quoted: { kind: "message", messageId: "request-answer:q1" },
    });
  });

  it("starts a thread at the answer message with its displayed words and sent time", () => {
    seatAskingBlock(ANSWERED_STAMP);
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Create thread" }));

    expect(threadCalls.createBotThread).toHaveBeenCalledWith(
      SCOPE.taskId,
      SCOPE.botChatId,
      { messageId: "request-answer:q1", at: NOW + 10, text: "US dollars" },
    );
  });

  it("labels the action Open thread when the viewer already has a thread at the answer", () => {
    const handle = __getOpenEpicRegistryForTests().peek(REQUEST_IDS.epicId);
    if (handle === null) throw new Error("The answer action task is not open");
    const thread = chatProjection(THREAD_ID, {
      parentId: SCOPE.botChatId,
      threadOf: SCOPE.botChatId,
      anchorMessageId: "request-answer:q1",
      ownedByViewer: true,
      userId: "viewer",
      hostId: SCOPE.hostId,
    });
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        allIds: [...state.chats.allIds, THREAD_ID],
        byId: { ...state.chats.byId, [THREAD_ID]: thread },
      },
    }));
    seatAskingBlock(ANSWERED_STAMP);
    renderAnswer("q1", true);

    expect(screen.getByRole("button", { name: "Open thread" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
  });

  it("uses the unanswered verdict as the reply text", () => {
    seatAskingBlock(
      stampOf("q1", QUESTION, settlement({ outcome: "skipped" })),
    );
    renderAnswer("q1", true);
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    expect(
      readCourierReply({ hostId: "host-a", chatId: REQUEST_IDS.chatId })?.text,
    ).toBe("Skipped");
  });
});

describe("answers without question actions", () => {
  it("offers no actions for permission or secret answers", () => {
    for (const [id, stamp] of [
      ["p1", stampOf("p1", null, settlement({ outcome: "allowedOnce" }))],
      [
        "s1",
        {
          ...stampOf("s1", null, settlement({ outcome: "provided" })),
          secret: { name: "TOKEN", reason: "Sign in" },
        },
      ],
    ] as const) {
      seatAskingBlock(stamp);
      const { unmount } = render(
        withScope(
          <UserMessageBody actions={null} message={answerRow(id)} />,
          true,
        ),
      );
      expect(document.querySelector("[data-courier-bubble-box]")).toBeNull();
      expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Create thread" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
      unmount();
    }
  });

  it("offers no actions while the asking block is unloaded", () => {
    renderAnswer("q1", true);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  });

  it("offers no actions in detailed view", () => {
    seatAskingBlock(ANSWERED_STAMP);
    renderAnswer("q1", false);
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create thread" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy text" })).toBeNull();
  });

  it("does not render an answer bubble immediately after its request", () => {
    const rows = [askingRow("q1", USD_ANSWER), answerRow("q1")];
    const visible = withoutHiddenRequestAnswers(
      rows,
      requestAnswerPlacements(rows, null),
    );

    expect(() =>
      render(
        withScope(
          <>
            {visible.map((message) => (
              <UserMessageBody
                key={message.id}
                actions={null}
                message={message}
              />
            ))}
          </>,
          true,
        ),
      ),
    ).not.toThrow();
    expect(document.querySelector("[data-request-answer]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
  });
});
