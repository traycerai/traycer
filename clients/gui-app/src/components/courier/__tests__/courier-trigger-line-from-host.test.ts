import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  runtimeEventSchema,
  type RuntimeEvent,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  accumulateTurnContent,
  createTurnContentState,
} from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import type {
  AnswersEvent,
  ConnectorLine,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  connectorLineText,
  courierConnectorLineOf,
} from "@/components/courier/courier-connector-lines";
import {
  courierAnsweredEvent,
  isCourierPersonSend,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import { stampedEvent } from "@/components/courier/outside-events";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { MessageSegment } from "@/stores/composer/chat-store";

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Assistant",
    providerLabel: "Provider",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const RECEIVER_LINE: ConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: { chatId: "worker-1", name: "Sentry triage" },
};

const WATCHING_LINE: ConnectorLine = {
  kind: "watching",
  provider: "sentry",
  bindingId: "binding-1",
  line: "All projects · Issue created · All levels",
};

const RETURNED_LINE: ConnectorLine = {
  kind: "receiver",
  provider: "sentry",
  receiver: null,
};

const HOST_TRIGGER_BLOCK_ID =
  "traycer_propose_trigger:00000000-0000-4000-8000-000000000001";
const HOST_REPLY_BLOCK_ID =
  "traycer_reply:00000000-0000-4000-8000-000000000002";

function parseEvent(event: unknown): RuntimeEvent {
  return runtimeEventSchema.parse(event);
}

function agentProposeEvents(
  blockId: string,
  startedAt: number,
  completedAt: number,
  between: ReadonlyArray<RuntimeEvent>,
): ReadonlyArray<RuntimeEvent> {
  return [
    parseEvent({
      type: "tool_call.started",
      blockId,
      timestamp: startedAt,
      toolName: "mcp__traycer_a2a__traycer_propose_trigger",
      agentMessageSend: null,
    }),
    ...between,
    parseEvent({
      type: "tool_call.completed",
      blockId,
      timestamp: completedAt,
      toolName: "mcp__traycer_a2a__traycer_propose_trigger",
      agentMessageSend: null,
      imageResults: [],
    }),
  ];
}

function computerTriggerLineEvent(
  connectorLine: ConnectorLine,
  timestamp: number,
): RuntimeEvent {
  return parseEvent({
    type: "tool_call.completed",
    blockId: HOST_TRIGGER_BLOCK_ID,
    timestamp,
    toolName: "traycer_propose_trigger",
    agentMessageSend: null,
    imageResults: [],
    connectorLine,
  });
}

function agentReplyEvents(
  blockId: string,
  message: string,
  startedAt: number,
  completedAt: number,
): ReadonlyArray<RuntimeEvent> {
  const send = {
    receiverAgentId: COURIER_PERSON_RECIPIENT,
    message,
    responseId: null,
    expectReply: false,
  };
  return [
    parseEvent({
      type: "tool_call.started",
      blockId,
      timestamp: startedAt,
      toolName: "mcp__traycer_a2a__traycer_reply",
      agentMessageSend: send,
    }),
    parseEvent({
      type: "tool_call.completed",
      blockId,
      timestamp: completedAt,
      toolName: "mcp__traycer_a2a__traycer_reply",
      agentMessageSend: send,
      imageResults: [],
    }),
  ];
}

function replyWithSavedLineEvent(input: {
  readonly blockId: string;
  readonly message: string;
  readonly timestamp: number;
  readonly connectorLine: ConnectorLine;
  readonly answersEvent: AnswersEvent | undefined;
}): RuntimeEvent {
  return parseEvent({
    type: "tool_call.completed",
    blockId: input.blockId,
    timestamp: input.timestamp,
    toolName: "traycer_reply",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: input.message,
      responseId: null,
      expectReply: false,
    },
    imageResults: [],
    connectorLine: input.connectorLine,
    ...(input.answersEvent === undefined
      ? {}
      : { answersEvent: input.answersEvent }),
  });
}

function projectTurn(
  events: ReadonlyArray<RuntimeEvent>,
): ReadonlyArray<MessageSegment> {
  const state = events.reduce(
    (acc, event) => accumulateTurnContent(acc, event),
    createTurnContentState(),
  );
  const blocks = state.blocks.map((block) => contentBlockSchema.parse(block));
  const assistant: Message = messageSchema.parse({
    role: "assistant",
    messageId: "m-turn-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Incident triage",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: 100,
    timestamp: 200,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
  });
  const input: RenderedMessagesInput = {
    messages: [assistant],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: "chat-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const { result, unmount } = renderHook(() =>
    useRenderedMessages(input, DISPLAY_CONTEXT),
  );
  const drawn = projectCourierTranscript({
    messages: result.current,
    judgingApprovalIds: new Set(),
    exchangePeers: NO_EXCHANGE_PEERS,
  });
  unmount();
  return drawn.flatMap((row) => row.segments);
}

function lineText(
  segment: MessageSegment,
  botName: string | null,
): string | null {
  const line = courierConnectorLineOf(segment);
  return line === null ? null : connectorLineText(line, botName);
}

describe("trigger quiet line from the computer's own block", () => {
  it.each<{
    readonly name: string;
    readonly connectorLine: ConnectorLine;
    readonly replyText: string;
    readonly expectedLine: string;
  }>([
    {
      name: "receiver line for a worker",
      connectorLine: RECEIVER_LINE,
      replyText: "Done. Sentry triage gets them now.",
      expectedLine: "Sentry › Sentry triage",
    },
    {
      name: "card of the worker that gets PagerDuty's incidents",
      connectorLine: {
        kind: "receiver",
        provider: "pagerduty",
        receiver: { chatId: "worker-1", name: "PagerDuty triage" },
        gets: "all",
      },
      replyText: "I’ve given PagerDuty to one of my workers.",
      expectedLine: "PagerDuty triage",
    },
    {
      name: "watching line",
      connectorLine: WATCHING_LINE,
      replyText: "I am watching all projects for new issues.",
      expectedLine: WATCHING_LINE.line,
    },
  ])(
    "draws the reply then the $name and hides the agent's call",
    ({ connectorLine, replyText, expectedLine }) => {
      const segments = projectTurn([
        ...agentProposeEvents("agent-call-1", 100, 120, [
          computerTriggerLineEvent(connectorLine, 110),
        ]),
        ...agentReplyEvents("reply-1", replyText, 130, 140),
      ]);

      expect(segments.map((segment) => segment.id)).toEqual([
        "reply-1",
        HOST_TRIGGER_BLOCK_ID,
      ]);
      expect(segments[0]).toMatchObject({ kind: "text", markdown: replyText });
      expect(lineText(segments[1], null)).toBe(expectedLine);
    },
  );

  it("draws only the reply when the computer wrote no block", () => {
    const segments = projectTurn([
      ...agentProposeEvents("agent-call-1", 100, 120, []),
      ...agentReplyEvents("reply-1", "No trigger was changed.", 130, 140),
    ]);

    expect(segments.map((segment) => segment.id)).toEqual(["reply-1"]);
    expect(segments[0]).toMatchObject({
      kind: "text",
      markdown: "No trigger was changed.",
    });
  });
});

describe("trigger quiet line saved on the bot's reply", () => {
  it("draws the reply's text then its line with distinct segment ids", () => {
    const segments = projectTurn([
      replyWithSavedLineEvent({
        blockId: HOST_REPLY_BLOCK_ID,
        message: "Sentry triage was deleted. I get the Sentry issues again.",
        timestamp: 110,
        connectorLine: RETURNED_LINE,
        answersEvent: undefined,
      }),
    ]);

    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      kind: "text",
      markdown: "Sentry triage was deleted. I get the Sentry issues again.",
    });
    expect(lineText(segments[1], "Incident triage")).toBe(
      "Sentry › Incident triage",
    );
    expect(segments[0].id).not.toBe(segments[1].id);
  });

  it("keeps the line under its own message when the bot sends a second message", () => {
    const segments = projectTurn([
      replyWithSavedLineEvent({
        blockId: HOST_REPLY_BLOCK_ID,
        message: "Sentry triage was deleted.",
        timestamp: 110,
        connectorLine: RETURNED_LINE,
        answersEvent: undefined,
      }),
      ...agentReplyEvents(
        "reply-2",
        "I get the Sentry issues again.",
        120,
        130,
      ),
    ]);

    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({
      kind: "text",
      markdown: "Sentry triage was deleted.",
    });
    expect(lineText(segments[1], "Incident triage")).toBe(
      "Sentry › Incident triage",
    );
    expect(segments[2]).toMatchObject({
      kind: "text",
      markdown: "I get the Sentry issues again.",
    });
  });

  it("draws the text, the waiting line, then the reply's own line without duplicates", () => {
    const segments = projectTurn([
      ...agentProposeEvents("agent-call-1", 100, 120, [
        computerTriggerLineEvent(WATCHING_LINE, 110),
      ]),
      replyWithSavedLineEvent({
        blockId: HOST_REPLY_BLOCK_ID,
        message: "Updated what I watch and took Sentry issues back.",
        timestamp: 130,
        connectorLine: RETURNED_LINE,
        answersEvent: undefined,
      }),
    ]);

    expect(segments.map((segment) => segment.id)).toEqual([
      HOST_REPLY_BLOCK_ID,
      HOST_TRIGGER_BLOCK_ID,
      `${HOST_REPLY_BLOCK_ID}:line`,
    ]);
    expect(segments[0]).toMatchObject({
      kind: "text",
      markdown: "Updated what I watch and took Sentry issues back.",
    });
    expect(lineText(segments[1], "Incident triage")).toBe(WATCHING_LINE.line);
    expect(lineText(segments[2], "Incident triage")).toBe(
      "Sentry › Incident triage",
    );
  });

  it("keeps person-send and answered-event identity on the reply only, not on its line", () => {
    const segments = projectTurn([
      replyWithSavedLineEvent({
        blockId: HOST_REPLY_BLOCK_ID,
        message: "I get the Sentry issues again.",
        timestamp: 110,
        connectorLine: RETURNED_LINE,
        answersEvent: { messageId: "outside-event-1" },
      }),
    ]);

    expect(segments).toHaveLength(2);
    const [replySegment, lineSegment] = segments;
    expect(isCourierPersonSend(replySegment)).toBe(true);
    expect(courierAnsweredEvent(replySegment)).toBe("outside-event-1");
    expect(isCourierPersonSend(lineSegment)).toBe(false);
    if (lineSegment.kind !== "tool") {
      throw new Error(`Expected tool segment, got ${lineSegment.kind}`);
    }
    expect(personMessageOf(lineSegment)).toBeNull();
    expect(stampedEvent(lineSegment)).toBeNull();
    expect(courierAnsweredEvent(lineSegment)).toBeNull();
  });
});
