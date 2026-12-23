import { describe, expect, it } from "vitest";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { deriveToolInputSummary } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { PERMISSION_WAITING_REASON_OPENING } from "@traycer/protocol/host/agent/gui/subscribe";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import type { MessageSegment } from "@/stores/composer/chat-store";
import { settlement } from "@/stores/chats/__tests__/request-test-support";

function approval(
  id: string,
  overrides: Partial<Extract<MessageSegment, { kind: "approval" }>>,
): MessageSegment {
  return {
    id,
    kind: "approval",
    toolName: "bash",
    description: null,
    inputSummary: "ls",
    inputDetail: null,
    decision: null,
    ...overrides,
  };
}

function kindsOf(segments: ReadonlyArray<MessageSegment>): string[] {
  return buildChatActivityTimeline(segments, {
    turnState: "complete",
    promotedToolBlockIds: new Set(),
    hideReasoning: false,
  }).map((item) =>
    item.kind === "segment" ? `segment:${item.segment.id}` : item.kind,
  );
}

const command: MessageSegment = {
  id: "command-1",
  kind: "command",
  command: "ls",
  cwd: null,
  exitCode: 0,
  isStreaming: false,
  endState: null,
  stopped: false,
  progress: null,
  startedAt: 0,
  backgroundTask: null,
  parentId: null,
};

describe("a permission request in the timeline", () => {
  it("stays its own item between activity, open or settled, where a plain settled approval folds into the group", () => {
    const stamp = { requestId: "req-1", input: null, secret: null };
    const open = approval("open", {
      request: { ...stamp, settlement: null },
    });
    const settled = approval("settled", {
      decision: { approved: true, reason: null },
      request: {
        ...stamp,
        settlement: settlement({ outcome: "allowedOnce" }),
      },
    });

    expect(kindsOf([command, open, command])).toEqual([
      "activity_group",
      "segment:open",
      "activity_group",
    ]);
    expect(kindsOf([command, settled, command])).toEqual([
      "activity_group",
      "segment:settled",
      "activity_group",
    ]);

    const plainSettled = approval("plain-settled", {
      decision: { approved: true, reason: null },
    });
    expect(kindsOf([command, plainSettled, command])).toEqual([
      "activity_group",
    ]);
  });
});

function call(
  id: string,
  toolName: string,
  input: Record<string, unknown>,
  status: "completed" | "errored",
): MessageSegment {
  return {
    id,
    kind: "tool",
    toolName,
    inputSummary: deriveToolInputSummary(toolName, input),
    inputDetail: deriveToolInputDetail(toolName, input),
    taskTodoItems: null,
    error: status === "errored" ? "Permission denied" : null,
    agentMessageSend: null,
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status,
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
    startedAt: 0,
    durationMs: null,
    parentId: null,
  };
}

function waitingCard(
  toolName: string,
  input: Record<string, unknown>,
): MessageSegment {
  return approval("card", {
    toolName,
    inputSummary: deriveToolInputSummary(toolName, input),
    decision: { approved: false, reason: null },
    request: {
      requestId: "req-1",
      input: null,
      secret: null,
      settlement: null,
    },
  });
}

function labelsOf(segments: ReadonlyArray<MessageSegment>): string[] {
  return buildChatActivityTimeline(segments, {
    turnState: "complete",
    promotedToolBlockIds: new Set(),
    hideReasoning: false,
  }).map((item) =>
    item.kind === "activity_group" ? item.group.label : item.id,
  );
}

describe("a call whose permission was denied or is waiting on the person", () => {
  it("is no work in the run: it adds no ran command, and a run of nothing else draws no group", () => {
    const input = { command: "rm -rf build" };

    expect(
      kindsOf([
        call("denied", "Bash", input, "errored"),
        waitingCard("Bash", input),
      ]),
    ).toEqual(["segment:card"]);
    expect(
      labelsOf([
        call("denied", "Bash", input, "errored"),
        waitingCard("Bash", input),
        call("ran", "Bash", input, "completed"),
      ]),
    ).toEqual(["card", "Ran 1 command"]);
  });

  it("called again while its request is open, is neither ran nor denied: only the open card shows", () => {
    const input = { command: "curl -X PUT https://example.com" };
    const repeat = approval("repeat", {
      toolName: "Bash",
      inputSummary: deriveToolInputSummary("Bash", input),
      decision: {
        approved: false,
        reason: `${PERMISSION_WAITING_REASON_OPENING}: this is the same as \`curl\`, which is still waiting for the person's approval.`,
      },
    });
    const refused = approval("refused", {
      toolName: "Bash",
      inputSummary: deriveToolInputSummary("Bash", input),
      decision: { approved: false, reason: "No." },
    });

    expect(
      labelsOf([
        call("first", "Bash", input, "errored"),
        waitingCard("Bash", input),
        call("again", "Bash", input, "errored"),
        repeat,
      ]),
    ).toEqual(["card"]);
    expect(
      labelsOf([call("refused-call", "Bash", input, "errored"), refused]),
    ).toEqual(["Denied 1 request"]);
  });

  it("is not counted as a tool used when it is not a command", () => {
    const tool = "mcp__github__create_issue";
    const input = { title: "Flaky test" };

    expect(
      labelsOf([
        call("waiting", tool, input, "errored"),
        waitingCard(tool, input),
        call("ran", tool, { title: "Other" }, "completed"),
      ]),
    ).toEqual(["card", "Used 1 tool"]);
  });
});
