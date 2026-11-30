import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type {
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
    working: false,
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
