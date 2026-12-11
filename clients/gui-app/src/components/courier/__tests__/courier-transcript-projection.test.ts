import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import type {
  ApprovalSegment,
  ChatMessage,
  MessageSegment,
  SubagentChildSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

function sendToPerson(input: {
  readonly id: string;
  readonly message: string;
  readonly status: ToolSegment["status"];
  readonly parentId: string | null;
}): ToolSegment {
  return {
    id: input.id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: input.message,
      responseId: `${input.id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: input.status,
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
    parentId: input.parentId,
  };
}

function subagent(
  id: string,
  parentId: string | null,
  children: ReadonlyArray<SubagentChildSegment>,
): SubagentSegment {
  return {
    id,
    kind: "subagent",
    toolImageResults: [],
    name: id,
    agentType: null,
    task: `${id} task`,
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: null,
    durationMs: null,
    spawnToolCallId: null,
    parentId,
    workflowMeta: null,
    children,
  };
}

const MAIN_TEXT: MessageSegment = {
  id: "plan",
  kind: "text",
  markdown: "Let me check.",
  isStreaming: false,
};

/** The person's question and the bot's finished turn that answers it. */
function exchange(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<ChatMessage> {
  return [
    { ...makeMessage(0, "user"), content: "what changed?" },
    { ...makeMessage(1, "assistant"), segments: [...segments], completedAt: 2 },
  ];
}

/** What a stopped bot's transcript draws, bubble by bubble. */
function drawn(messages: ReadonlyArray<ChatMessage>): ReadonlyArray<string> {
  return projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
  }).flatMap((row) =>
    row.role === "user"
      ? [`person: ${row.content}`]
      : row.segments.map((segment) =>
          segment.kind === "text"
            ? `${segment.id}: ${segment.markdown}`
            : `${segment.id}: ${segment.kind}`,
        ),
  );
}

describe("projectCourierTranscript: what an exchange draws", () => {
  it("draws a subagent's sends to the person, at any depth and in order, under each send's own id", () => {
    expect(
      drawn(
        exchange([
          MAIN_TEXT,
          subagent("scout", null, [
            sendToPerson({
              id: "send-found",
              message: "Found it.",
              status: "completed",
              parentId: "scout",
            }),
            subagent("tester", "scout", [
              sendToPerson({
                id: "send-pass",
                message: "The tests pass.",
                status: "completed",
                parentId: "tester",
              }),
            ]),
          ]),
        ]),
      ),
    ).toEqual([
      "person: what changed?",
      "send-found: Found it.",
      "send-pass: The tests pass.",
    ]);
  });

  it("draws no subagent's send that did not finish cleanly", () => {
    expect(
      drawn(
        exchange([
          subagent("scout", null, [
            sendToPerson({
              id: "send-refused",
              message: "Half done.",
              status: "errored",
              parentId: "scout",
            }),
          ]),
          sendToPerson({
            id: "send-done",
            message: "Done.",
            status: "completed",
            parentId: null,
          }),
        ]),
      ),
    ).toEqual(["person: what changed?", "send-done: Done."]);
  });
});

function approvalOf(approved: boolean | null): ApprovalSegment {
  return {
    id: "approval-1",
    kind: "approval",
    toolName: "bash",
    description: "Run the tests",
    inputSummary: "bun test",
    inputDetail: null,
    decision: approved === null ? null : { approved, reason: null },
  };
}

const REASON: MessageSegment = {
  id: "reason",
  kind: "text",
  markdown: "I need to run the tests first.",
  isStreaming: false,
};

function projected(
  messages: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({ messages, judgingApprovalIds: new Set() });
}

describe("projectCourierTranscript: the agent's own prose", () => {
  it("draws no text of a finished exchange that sent the person nothing, and drops the row", () => {
    const messages = exchange([MAIN_TEXT]);
    expect(drawn(messages)).toEqual(["person: what changed?"]);
    expect(projected(messages).map((row) => row.role)).toEqual(["user"]);
  });

  it("draws no text before a settled approval, and keeps the approval", () => {
    expect(drawn(exchange([REASON, approvalOf(true)]))).toEqual([
      "person: what changed?",
      "approval-1: approval",
    ]);
  });

  it("draws no text before a waiting approval, which the lower surface draws instead", () => {
    const messages = exchange([REASON, approvalOf(null)]);
    expect(drawn(messages)).toEqual(["person: what changed?"]);
    expect(projected(messages).map((row) => row.role)).toEqual(["user"]);
  });

  it.each([
    ["running", "running"],
    ["settled", null],
  ] as const)(
    "draws no assistant row left with nothing, %s",
    (_state, runState) => {
      const messages: ReadonlyArray<ChatMessage> = [
        { ...makeMessage(0, "user"), content: "what changed?" },
        {
          ...makeMessage(1, "assistant"),
          segments: [MAIN_TEXT],
          runState,
          completedAt: runState === null ? 2 : null,
        },
      ];
      expect(projected(messages).map((row) => row.role)).toEqual(["user"]);
    },
  );

  it("draws a send to the person exactly as before, as text under the send's own id at the send's time", () => {
    const send = sendToPerson({
      id: "send-1",
      message: "The tests pass.",
      status: "completed",
      parentId: null,
    });
    const rows = projected(exchange([MAIN_TEXT, send, REASON]));
    expect(rows).toHaveLength(2);
    const segments = rows[1].segments;
    expect(segments).toEqual([
      {
        id: "send-1",
        kind: "text",
        markdown: "The tests pass.",
        isStreaming: false,
      },
    ]);
    expect(courierSegmentTime(segments[0])).toBe(1);
  });
});

describe("projectCourierTranscript: a person's reaction", () => {
  const reactionRow: ChatMessage = {
    ...makeMessage(5, "user"),
    structuredContent: personReactionContent({
      onMessageId: "record-1",
      onBlockId: "send-1",
      emoji: "👍",
    }),
  };

  it("is never a bubble: the row is dropped and its neighbours stay", () => {
    const send = sendToPerson({
      id: "send-1",
      message: "The tests pass.",
      status: "completed",
      parentId: null,
    });
    const messages = [...exchange([MAIN_TEXT, send]), reactionRow];

    expect(drawn(messages)).toEqual([
      "person: what changed?",
      "send-1: The tests pass.",
    ]);
    expect(projected(messages).map((row) => row.id)).not.toContain(
      reactionRow.id,
    );
  });

  it("is dropped when it is a cleared reaction too", () => {
    const cleared: ChatMessage = {
      ...reactionRow,
      structuredContent: personReactionContent({
        onMessageId: "record-1",
        onBlockId: "send-1",
        emoji: null,
      }),
    };

    expect(projected([cleared])).toEqual([]);
  });

  it("does not drop a typed message from the person", () => {
    expect(
      projected([{ ...makeMessage(6, "user"), content: "thanks" }]).map(
        (row) => row.content,
      ),
    ).toEqual(["thanks"]);
  });
});
