import { describe, expect, it } from "vitest";
import type { ConnectorLine } from "@traycer/protocol/persistence/epic/outside-conversation";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierConnectorLineOf } from "@/components/courier/courier-connector-lines";
import { isCourierLine } from "@/components/courier/courier-lines";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import type {
  ApprovalSegment,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

const BASE = new Date(2026, 11, 25, 10).getTime();

function changed(line: string): ConnectorLine {
  return {
    kind: "changed",
    provider: "sentry",
    outcome: "done",
    line,
    url: null,
    always: null,
  };
}

function call(
  id: string,
  connectorLine: ConnectorLine | undefined,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__sentry__update_issue",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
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
    startedAt: BASE,
    durationMs: 1,
    parentId: null,
    connectorLine,
  };
}

function subagent(children: SubagentSegment["children"]): SubagentSegment {
  return {
    id: "card",
    kind: "subagent",
    toolImageResults: [],
    name: "helper",
    agentType: null,
    task: "work",
    progressUpdates: [],
    result: null,
    isStreaming: false,
    endState: null,
    stopped: false,
    startedAt: null,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    children,
  };
}

function project(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<MessageSegment> {
  return projectCourierTranscript({
    messages: [
      {
        ...makeMessageAt(1, "assistant", BASE),
        completedAt: BASE + 10,
        segments,
      },
    ],
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  }).flatMap((row) => row.segments);
}

function lineWords(segments: ReadonlyArray<MessageSegment>) {
  return segments.map((segment) => courierConnectorLineOf(segment)?.line);
}

describe("Focused connector line projection", () => {
  it("draws a finished change as a line, a subagent's too", () => {
    const projected = project([
      call("top", changed("Resolved CHECKOUT-42")),
      subagent([call("nested", changed("Resolved CHECKOUT-43"))]),
    ]);

    expect(lineWords(projected)).toEqual([
      "Resolved CHECKOUT-42",
      "Resolved CHECKOUT-43",
    ]);
    expect(projected.every(isCourierLine)).toBe(true);
  });

  it.each<{ name: string; line: ConnectorLine | undefined }>([
    {
      name: "a watching line",
      line: {
        kind: "watching",
        provider: "sentry",
        bindingId: "binding-1",
        line: "Watching checkout-web",
      },
    },
    {
      name: "a receiver line",
      line: {
        kind: "receiver",
        provider: "sentry",
        receiver: { chatId: "chat-triage", name: "Triage" },
      },
    },
    {
      name: "a place line",
      line: {
        kind: "place",
        provider: "slack",
        place: { id: "C1", name: "#sentry-alerts", kind: "public" },
        thread: null,
        threadTitle: null,
        level: "mentions",
        receiver: null,
      },
    },
    { name: "no line", line: undefined },
  ])("draws nothing for a call with $name", ({ line }) => {
    expect(
      project([call("top", line), subagent([call("nested", line)])]),
    ).toEqual([]);
  });

  it("keeps the card of an approval that asked about the change", () => {
    const settled: ApprovalSegment = {
      id: "approval-block",
      kind: "approval",
      toolName: "mcp__sentry__update_issue",
      description: "Resolve the issue",
      inputSummary: null,
      inputDetail: null,
      decision: { approved: true, reason: null },
      connectorLine: changed("Resolved CHECKOUT-42"),
      request: {
        requestId: "change-1",
        input: null,
        secret: null,
        settlement: {
          outcome: "allowedOnce",
          at: BASE,
          by: "owner",
          answers: [],
          note: null,
        },
        change: {
          provider: "sentry",
          question: "Resolve this issue in Sentry?",
          subject: "CHECKOUT-42",
          url: null,
          always: null,
        },
      },
    };

    const projected = project([settled]);

    expect(projected).toEqual([settled]);
    expect(projected.some(isCourierLine)).toBe(false);
  });
});
