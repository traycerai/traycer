import {
  courierExchangeOf,
  NO_EXCHANGE_PEERS,
} from "@/components/courier/courier-bot-exchanges";
import { describe, expect, it } from "vitest";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { WEBHOOK_STAMP } from "@/components/chat/__tests__/webhook-chat-fixtures";
import {
  courierLiftedSendCard,
  courierSegmentTime,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  sendToPerson,
  subagent,
} from "@/components/courier/__tests__/courier-send-fixtures";
import { setupRow } from "@/components/courier/__tests__/courier-setup-row-fixture";
import {
  choiceField,
  questionInput,
  settlement,
} from "@/stores/chats/__tests__/request-test-support";
import type {
  ApprovalSegment,
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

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
    exchangePeers: NO_EXCHANGE_PEERS,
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

describe("projectCourierTranscript: words nobody outside got", () => {
  it("draws them once the message they answer has ended, on the same turn row", () => {
    const [question, turn] = exchange([
      { ...MAIN_TEXT, answersEvent: { messageId: "message-0" } },
    ]);
    const outside = (ended: boolean): ChatMessage => ({
      ...question,
      externalMessage: {
        sender: { displayName: "Priya Shah", provider: "slack" },
        replyable: true,
        late: false,
        ...(ended ? { ended: true as const } : {}),
      },
    });

    expect(drawn([outside(false), turn])).toEqual(["person: what changed?"]);
    expect(drawn([outside(true), turn])).toEqual([
      "person: what changed?",
      "plan: Let me check.",
    ]);
  });
});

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
      exchangePeers: NO_EXCHANGE_PEERS,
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

describe("projectCourierTranscript: nested connector proposal cards", () => {
  function proposedTool(
    id: string,
    parentId: string,
    stamp: Pick<ToolSegment, "connectorProposal" | "triggerProposal">,
  ): ToolSegment {
    return {
      ...sendToPerson({ id, message: "", status: "completed", parentId }),
      agentMessageSend: null,
      ...stamp,
    };
  }

  it("keeps connector and trigger stamps in order through nested bot calls", () => {
    const connector = proposedTool("nested-connector", "scout", {
      connectorProposal: {
        catalogueId: "github",
        reason: "Find relevant issues.",
        dismissed: false,
      },
    });
    const trigger = proposedTool("nested-trigger", "reviewer", {
      triggerProposal: {
        catalogueId: "sentry",
        scopeKey: "project:checkout-web",
        scopeLabel: "checkout-web",
        eventKind: "issue.created",
        filters: {},
        reason: "Watch checkout errors.",
        installSnapshot: { state: "disconnected" },
        dismissed: false,
      },
    });
    const rows = projected(
      exchange([
        subagent("scout", null, [
          connector,
          subagent("reviewer", "scout", [trigger]),
        ]),
      ]),
    );
    const calls = rows.flatMap((row) =>
      row.role === "assistant" ? row.segments : [],
    );

    expect(calls.map((call) => call.id)).toEqual([
      "nested-connector",
      "nested-trigger",
    ]);
    expect(calls).toMatchObject([
      { connectorProposal: { catalogueId: "github" } },
      { triggerProposal: { catalogueId: "sentry" } },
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
  return projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    messages,
    judgingApprovalIds: new Set(),
  });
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

  it.each([true, false])(
    "keeps a browser shortcut in its original place without a reply time (mixed %s)",
    (mixed) => {
      const card: MessageSegment = {
        id: "card",
        kind: "text",
        markdown: "Browser · Primary",
        isStreaming: false,
        sentAt: 42,
        browserSession: {
          hostId: "studio",
          sessionId: "trail",
          profile: "primary",
          tabId: "map",
        },
      };
      const rows = projected(
        exchange(
          mixed
            ? [
                {
                  id: "draft",
                  kind: "text",
                  markdown: "private",
                  isStreaming: false,
                },
                card,
                sendWithExternalReply("queued"),
              ]
            : [card],
        ),
      );
      expect(rows).toHaveLength(2);
      const parts = rows[1].segments;
      expect(parts).toHaveLength(mixed ? 2 : 1);
      expect(parts[0]).toEqual(card);
      expect(courierSegmentTime(parts[0])).toBeNull();
    },
  );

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

describe("projectCourierTranscript: a new bot's greeting turn", () => {
  const FAILED: MessageSegment = {
    id: "failed",
    kind: "error",
    message: "The model could not be reached.",
    recoverable: false,
    code: null,
    failure: null,
    hostTimestamp: null,
  };
  const UNCHECKED_WARNING: MessageSegment = {
    id: "shell-gate-unchecked:c1",
    kind: "provider_notice",
    status: "completed",
    noticeKind: "harness_message",
    tone: "warning",
    title: "Command ran unchecked",
    message: "Traycer did not check this command before it ran: python",
    details: [],
    receipt: null,
    parentId: null,
  };

  /** The greeting instruction, the bot's turn, then the person's reply and its answer. */
  function greetingChat(
    greetingTurn: ReadonlyArray<MessageSegment>,
  ): ReadonlyArray<ChatMessage> {
    return [
      {
        ...makeMessage(0, "user"),
        id: botGreetingMessageId("chat-1"),
        content: "Greet the person.",
        agentSenderInfo: {
          agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
          senderTitle: null,
          expectReply: false,
          responseId: null,
        },
      },
      {
        ...makeMessage(1, "assistant"),
        segments: [...greetingTurn],
        manualRungAnchorId: FAILED.id,
        completedAt: 2,
      },
      { ...makeMessage(2, "user"), content: "hello" },
      {
        ...makeMessage(3, "assistant"),
        segments: [FAILED],
        manualRungAnchorId: FAILED.id,
        completedAt: 4,
      },
    ];
  }

  it("drops the greeting row and a greeting turn that carries only an error, and keeps the same error in a later turn", () => {
    expect(drawn(greetingChat([FAILED]))).toEqual([
      "person: hello",
      "failed: error",
    ]);
  });

  it("keeps the unchecked-command warning of a failed greeting turn and drops its error", () => {
    expect(drawn(greetingChat([FAILED, UNCHECKED_WARNING]))).toEqual([
      "shell-gate-unchecked:c1: provider_notice",
      "person: hello",
      "failed: error",
    ]);
  });

  it("treats a row under the greeting's reserved id that Traycer did not send as an ordinary row, dropping nothing for it", () => {
    const [greeting, ...rest] = greetingChat([FAILED]);

    expect(drawn([{ ...greeting, agentSenderInfo: null }, ...rest])).toEqual([
      "person: Greet the person.",
      "failed: error",
      "person: hello",
      "failed: error",
    ]);
  });

  it("keeps a greeting turn that sent the person something, without the greeting row", () => {
    expect(
      drawn(
        greetingChat([
          sendToPerson({
            id: "send-hello",
            message: "Hi, I'm here.",
            status: "completed",
            parentId: null,
          }),
          FAILED,
        ]),
      ),
    ).toEqual([
      "send-hello: Hi, I'm here.",
      "failed: error",
      "person: hello",
      "failed: error",
    ]);
  });

  it("keeps a peer line from a greeting turn and hides its recovery error", () => {
    const peerSend: ToolSegment = {
      id: "greeting-peer-send",
      kind: "tool",
      toolName: "mcp__traycer_a2a__traycer_send_message",
      inputSummary: null,
      inputDetail: null,
      taskTodoItems: null,
      error: null,
      agentMessageSend: {
        receiverAgentId: "peer-agent",
        message: "hello",
        responseId: "response",
        expectReply: false,
      },
      managedCommand: null,
      agentMessageReceipt: {
        receiverAgentId: "peer-agent",
        messageId: "receipt",
      },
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
    };
    const output = projectCourierTranscript({
      messages: greetingChat([peerSend, FAILED]).slice(0, 2),
      judgingApprovalIds: new Set(),
      exchangePeers: new Map([["peer-agent", "peer-chat"]]),
    });
    expect(output).toHaveLength(1);
    const completion = output[0];
    expect(completion.role).toBe("assistant");
    if (completion.role === "assistant") {
      expect(courierExchangeOf(completion.segments[0])?.peers).toEqual([
        "peer-chat",
      ]);
      expect(
        completion.segments.some((segment) => segment.kind === "error"),
      ).toBe(false);
    }
  });

  it("keeps only the first message of a greeting turn stopped before its question: no greeting row, no question card, no error", () => {
    const stopped: ChatMessage = {
      ...makeMessage(1, "assistant"),
      segments: [
        sendToPerson({
          id: "send-hello",
          message: "Hi Sam, I'm here.",
          status: "completed",
          parentId: null,
        }),
      ],
      completedAt: 2,
      stopped: {
        stoppedAt: 2,
        reason: null,
        turnHadOutput: true,
        turnReplySegments: [],
      },
    };

    expect(drawn([greetingChat([])[0], stopped])).toEqual([
      "send-hello: Hi Sam, I'm here.",
    ]);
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

describe("projectCourierTranscript: the worktree setup line", () => {
  it.each([
    ["a failed setup", ["failed"]],
    [
      "one repository failed and one still setting up",
      ["failed", "setting-up"],
    ],
    ["a retry running after a failure", ["retrying"]],
  ] as const)("keeps the live line whole for %s", (_name, states) => {
    const row = setupRow(true, states);

    const result = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: [row],
      judgingApprovalIds: new Set(),
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toBe(row);
  });

  it.each([
    ["a live setup script that never failed", true, "setting-up"],
    ["a live finished setup", true, "ready"],
    ["a live cancelled setup", true, "cancelled"],
    ["a closed window's failure", false, "failed"],
    ["a closed window's retry", false, "retrying"],
  ] as const)("drops %s", (_name, isActive, state) => {
    expect(drawn([setupRow(isActive, [state])])).toEqual([]);
  });
});

describe("projectCourierTranscript: a webhook's card", () => {
  it("stands on its own in the bot's conversation, from a subagent too", () => {
    const card: ToolSegment = {
      ...sendToPerson({
        id: "webhook-card",
        message: "",
        status: "completed",
        parentId: "scout",
      }),
      agentMessageSend: null,
      webhook: WEBHOOK_STAMP,
    };

    expect(drawn(exchange([subagent("scout", null, [card])]))).toEqual([
      "person: what changed?",
      "webhook-card: tool",
    ]);
  });
});
