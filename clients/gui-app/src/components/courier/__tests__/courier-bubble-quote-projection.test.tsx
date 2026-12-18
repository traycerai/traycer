import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ToolCallQuotedPersonMessage } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  courierSegmentQuote,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

type AssistantMessage = Extract<Message, { role: "assistant" }>;
type ToolCallBlock = Extract<
  AssistantMessage["blocks"][number],
  { type: "tool_call" }
>;

const QUOTE: ToolCallQuotedPersonMessage = {
  messageId: "person-message-1",
  text: "Can you check the deploy?",
  senderUserId: "user-1",
};

const DISPLAY: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Bot",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function personSend(
  overrides: Pick<ToolCallBlock, "status" | "error">,
): ToolCallBlock {
  return {
    type: "tool_call",
    blockId: "send-1",
    toolName: "traycer_a2a/traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: "The deploy is green.",
      responseId: null,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    request: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    timestamp: 2002,
    startedAt: 2002,
    endedAt: 2002,
    imageResults: [],
    sandbox: null,
    ...overrides,
  };
}

function renderedRows(block: ToolCallBlock): ReadonlyArray<ChatMessage> {
  const turn: AssistantMessage = {
    role: "assistant",
    messageId: "turn-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot-1",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [block],
    startedAt: 2000,
    timestamp: 2000,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
  const { result } = renderHook(() =>
    useRenderedMessages(
      {
        messages: [turn],
        events: [],
        rowContext: {},
        pendingUserMessages: [],
        withdrawnMessageId: null,
        liveAssistantMessage: null,
        activeTurn: null,
        runStatus: "idle",
        setupCardWindows: [],
        epicId: "epic-1",
        ownerId: "owner-1",
        ownerKind: "chat",
        viewTabId: "tab-1",
      },
      DISPLAY,
    ),
  );
  return result.current;
}

function bubblesOf(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage["segments"][number]> {
  return projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages: rows,
    judgingApprovalIds: new Set(),
  }).flatMap((row) => row.segments);
}

describe("a bot's send to the person in the courier transcript", () => {
  it("projects into a bubble that carries the host's quoted person message", () => {
    const rows = renderedRows({
      ...personSend({ status: "completed", error: null }),
      quotedPersonMessage: QUOTE,
    });

    const bubbles = bubblesOf(rows);

    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]).toMatchObject({
      kind: "text",
      markdown: "The deploy is green.",
    });
    expect(courierSegmentQuote(bubbles[0])).toEqual(QUOTE);
  });

  it("reads a send from an older host, which names no quote, as a bubble with none", () => {
    const rows = renderedRows(personSend({ status: "completed", error: null }));

    const tool = rows[0].segments.find(
      (segment): segment is ToolSegment => segment.kind === "tool",
    );
    const bubbles = bubblesOf(rows);

    expect(tool).toBeDefined();
    expect(Object.hasOwn(tool ?? {}, "quotedPersonMessage")).toBe(false);
    expect(bubbles).toHaveLength(1);
    expect(courierSegmentQuote(bubbles[0])).toBeNull();
  });

  it("carries the send's next steps onto its bubble, and none for a send that offers none", () => {
    const [withSteps] = bubblesOf(
      renderedRows({
        ...personSend({ status: "completed", error: null }),
        nextSteps: ["Go ahead", "Hold off"],
      }),
    );
    const [withoutSteps] = bubblesOf(
      renderedRows({
        ...personSend({ status: "completed", error: null }),
        nextSteps: [],
      }),
    );

    expect(withSteps).toMatchObject({
      kind: "text",
      nextSteps: ["Go ahead", "Hold off"],
    });
    expect(Object.hasOwn(withoutSteps, "nextSteps")).toBe(false);
  });

  it("draws no bubble, so no quote, for a send that errored", () => {
    const rows = renderedRows({
      ...personSend({ status: "errored", error: "send refused" }),
      quotedPersonMessage: QUOTE,
    });

    expect(bubblesOf(rows)).toEqual([]);
  });
});
