import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  courierLiftedSendCard,
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  choiceField,
  questionInput,
  settlement,
} from "@/stores/chats/__tests__/request-test-support";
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

  it("draws a question the agent raised for the person, open or settled, as its own call", () => {
    const asked = (id: string, settled: boolean): ToolSegment => ({
      ...sendToPerson({ id, message: "", status: "completed", parentId: null }),
      agentMessageSend: null,
      // A real question, as the host stamps one: an input, and for the
      // settled one the answer it was given.
      request: {
        requestId: `${id}-request`,
        input: questionInput(null, [choiceField("env", {})]),
        secret: null,
        settlement: settled
          ? settlement({
              outcome: "answered",
              answers: [
                { fieldId: "env", value: { optionIds: ["b"], text: null } },
              ],
            })
          : null,
      },
    });
    expect(
      drawn(
        exchange([MAIN_TEXT, asked("open-ask", false), asked("done", true)]),
      ),
    ).toEqual(["person: what changed?", "open-ask: tool", "done: tool"]);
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

describe("courierLiftedSendCard", () => {
  it("names the subagent card a lifted send came from, the outermost one when they nest, and none for the bot's own send", () => {
    const projectedSends = projectCourierTranscript({
      messages: exchange([
        sendToPerson({
          id: "send-own",
          message: "Own.",
          status: "completed",
          parentId: null,
        }),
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
      judgingApprovalIds: new Set(),
    }).flatMap((row) => (row.role === "assistant" ? row.segments : []));

    expect(
      projectedSends.map((segment) => [
        segment.id,
        courierLiftedSendCard(segment),
      ]),
    ).toEqual([
      ["send-own", null],
      ["send-found", "scout"],
      ["send-pass", "scout"],
    ]);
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

function sendWithExternalReply(
  status: ExternalReplyStamp["status"],
): ToolSegment {
  return {
    ...sendToPerson({
      id: "external-send-1",
      message: "The report is ready.",
      status: "completed",
      parentId: null,
    }),
    externalReply: { sendId: "send-1", status },
  };
}

describe("projectCourierTranscript: host warnings", () => {
  it("keeps the unchecked-command warning and drops other notices", () => {
    const notice = (id: string): MessageSegment => ({
      id,
      kind: "provider_notice",
      status: "completed",
      noticeKind: "harness_message",
      tone: "warning",
      title: "Command ran unchecked",
      message: "Traycer did not check this command before it ran: python",
      details: [],
      receipt: null,
      parentId: null,
    });
    expect(
      drawn(exchange([notice("shell-gate-unchecked:c1"), notice("other")])),
    ).toEqual([
      "person: what changed?",
      "shell-gate-unchecked:c1: provider_notice",
    ]);
  });
});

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

  it("keeps stamped recovery text at its own time and still drops unstamped prose", () => {
    const stamped: MessageSegment = {
      id: "recovery-text",
      kind: "text",
      markdown: "The event was received.",
      isStreaming: false,
      sentAt: 4_200,
      externalReply: { sendId: "recovery-send", status: "queued" },
    };
    const rows = projected(
      exchange([
        stamped,
        {
          id: "local-plan",
          kind: "text",
          markdown: "internal",
          isStreaming: false,
        },
      ]),
    );

    expect(rows).toHaveLength(2);
    const projectedRow = rows.at(1);
    if (projectedRow === undefined)
      throw new Error("The external recovery text was not projected.");
    expect(projectedRow.segments).toEqual([stamped]);
    const projectedText = projectedRow.segments.at(0);
    if (projectedText === undefined || projectedText.kind !== "text")
      throw new Error("The external recovery text was not projected.");
    expect(projectedText.externalReply).toEqual({
      sendId: "recovery-send",
      status: "queued",
    });
    expect(courierSegmentTime(projectedText)).toBe(4_200);
  });

  it("projects a person send's external reply stamp without moving its timestamp on status updates", () => {
    const queued = projected(
      exchange([MAIN_TEXT, sendWithExternalReply("queued"), REASON]),
    );
    const refused = projected(
      exchange([MAIN_TEXT, sendWithExternalReply("refused"), REASON]),
    );
    const posted = projected(
      exchange([MAIN_TEXT, sendWithExternalReply("posted"), REASON]),
    );
    const unknown = projected(
      exchange([MAIN_TEXT, sendWithExternalReply("unknown"), REASON]),
    );

    for (const [rows, status] of [
      [queued, "queued"],
      [refused, "refused"],
      [posted, "posted"],
      [unknown, "unknown"],
    ] as const) {
      expect(rows).toHaveLength(2);
      const text = rows[1]?.segments.find(
        (segment) => segment.id === "external-send-1",
      );
      expect(text).toMatchObject({
        id: "external-send-1",
        kind: "text",
        externalReply: { sendId: "send-1", status },
      });
      if (text === undefined)
        throw new Error("The person-facing send was not projected.");
      expect(courierSegmentTime(text)).toBe(1);
    }
  });
});
