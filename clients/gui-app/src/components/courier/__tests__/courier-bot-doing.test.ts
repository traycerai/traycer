import { describe, expect, it } from "vitest";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  courierBotDoing,
  courierWorkingLineState,
  courierWorkingLineText,
  type CourierBotDoing,
} from "@/components/courier/courier-bot-doing";
import type {
  ChatMessage,
  CommandSegment,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

function row(
  segments: ReadonlyArray<MessageSegment>,
  runState: ChatMessage["runState"],
): ChatMessage {
  return { ...makeMessage(1, "assistant"), segments, runState };
}

function running(segments: ReadonlyArray<MessageSegment>): ChatMessage {
  return row(segments, "running");
}

function tool(toolName: string, overrides: Partial<ToolSegment>): ToolSegment {
  return {
    ...personSend("tool-1", "", 1),
    toolName,
    agentMessageSend: null,
    status: "streaming",
    isStreaming: true,
    ...overrides,
  };
}

function streamingSend(receiverAgentId: string): ToolSegment {
  return {
    ...personSend("send-1", "hello", 1),
    agentMessageSend: {
      receiverAgentId,
      message: "hello",
      responseId: null,
      expectReply: false,
    },
    status: "streaming",
    isStreaming: true,
  };
}

function command(isStreaming: boolean): CommandSegment {
  return {
    id: "command-1",
    kind: "command",
    command: "ls",
    cwd: null,
    exitCode: null,
    isStreaming,
    endState: null,
    progress: null,
    startedAt: 1,
    backgroundTask: false,
    stopped: false,
    parentId: null,
  };
}

function subagent(isStreaming: boolean): SubagentSegment {
  return {
    id: "subagent-1",
    kind: "subagent",
    toolImageResults: [],
    name: "helper",
    agentType: null,
    task: "task",
    progressUpdates: [],
    result: null,
    isStreaming,
    endState: null,
    stopped: false,
    startedAt: 1,
    durationMs: null,
    spawnToolCallId: null,
    parentId: null,
    workflowMeta: null,
    children: [],
  };
}

function streaming(kind: "reasoning" | "text", isStreaming: boolean) {
  return kind === "reasoning"
    ? ({
        id: "reasoning-1",
        kind,
        markdown: "",
        isStreaming,
        durationMs: null,
      } satisfies MessageSegment)
    : ({
        id: "text-1",
        kind,
        markdown: "",
        isStreaming,
      } satisfies MessageSegment);
}

function compaction(status: "streaming" | "completed"): MessageSegment {
  return {
    id: "compaction-1",
    kind: "compaction",
    status,
    notApplied: false,
    trigger: "auto",
    preTokens: null,
    postTokens: null,
    durationMs: null,
    summary: null,
    error: null,
  };
}

function notice(
  status: "streaming" | "completed",
  presentation: "retry" | undefined,
): MessageSegment {
  return {
    id: "notice-1",
    kind: "provider_notice",
    status,
    noticeKind: "harness_message",
    presentation,
    tone: "info",
    title: "Retrying",
    message: null,
    details: [],
    receipt: null,
    parentId: null,
  };
}

describe("courierBotDoing: the step in flight", () => {
  const cases: ReadonlyArray<
    readonly [string, ReadonlyArray<MessageSegment>, CourierBotDoing]
  > = [
    ["streaming reasoning", [streaming("reasoning", true)], "thinking"],
    ["streaming text", [streaming("text", true)], "thinking"],
    ["a running command", [command(true)], "runningCommand"],
    ["a running subagent", [subagent(true)], "runningSubagent"],
    ["a compaction", [compaction("streaming")], "compacting"],
    ["a retry notice", [notice("streaming", "retry")], "retrying"],
    [
      "a streaming notice that is not a retry",
      [notice("streaming", undefined)],
      "working",
    ],
    ["a send to the person", [streamingSend("person")], "writingToYou"],
    ["a send to a worker", [streamingSend("agent-7")], "messagingWorker"],
    ["Read", [tool("Read", {})], "reading"],
    ["Glob", [tool("Glob", {})], "reading"],
    ["Grep", [tool("Grep", {})], "searching"],
    ["Edit", [tool("Edit", {})], "editing"],
    ["Bash", [tool("Bash", {})], "runningCommand"],
    [
      "the browser repl tool",
      [tool("mcp__traycer_browser__repl", {})],
      "browsing",
    ],
    ["an unknown mcp tool", [tool("mcp__other__thing", {})], "usingTool"],
    ["a hook", [tool("PreToolUse hook", {})], "usingTool"],
  ];

  it.each(cases)("%s", (_name, segments, expected) => {
    expect(courierBotDoing([running(segments)])).toBe(expected);
  });
});

describe("courierBotDoing: which segment and which row", () => {
  it("takes the latest segment in flight over an earlier one", () => {
    expect(
      courierBotDoing([
        running([streaming("reasoning", true), tool("Grep", {})]),
      ]),
    ).toBe("searching");
  });

  it("falls back to an earlier streaming segment when the trailing tool is done", () => {
    expect(
      courierBotDoing([
        running([
          streaming("reasoning", true),
          tool("Grep", { isStreaming: false, status: "completed" }),
        ]),
      ]),
    ).toBe("thinking");
  });

  it("is working when nothing is in flight", () => {
    expect(
      courierBotDoing([
        running([
          streaming("reasoning", false),
          tool("Grep", { isStreaming: false, status: "completed" }),
        ]),
      ]),
    ).toBe("working");
  });

  it("is working before the row has any segment", () => {
    expect(courierBotDoing([running([])])).toBe("working");
  });

  it("is stopping while the row is stopping, whatever is in flight", () => {
    expect(courierBotDoing([row([tool("Bash", {})], "stopping")])).toBe(
      "stopping",
    );
  });

  it("is working when no assistant row is running", () => {
    expect(
      courierBotDoing([makeMessage(0, "user"), row([tool("Bash", {})], null)]),
    ).toBe("working");
  });

  it("reads the last running assistant row, not an earlier one", () => {
    expect(
      courierBotDoing([
        running([tool("Bash", {})]),
        { ...running([tool("Grep", {})]), id: "message-2" },
      ]),
    ).toBe("searching");
  });
});

describe("the working line's state and wording", () => {
  it("waits on the workers once the bot's turn ended and workers run", () => {
    expect(
      courierWorkingLineState({
        working: false,
        doing: "working",
        workers: 13,
      }),
    ).toEqual({ kind: "waiting", workers: 13 });
  });

  it.each([
    ["the bot works with workers running", true, 3],
    ["the bot is idle and no worker runs", false, 0],
  ])("shows the bot's own step when %s", (_name, working, workers) => {
    expect(
      courierWorkingLineState({ working, doing: "reading", workers }),
    ).toEqual({ kind: "bot", doing: "reading" });
  });

  it.each([
    [{ kind: "waiting", workers: 13 } as const, "Waiting on 13 workers…"],
    [{ kind: "waiting", workers: 1 } as const, "Waiting on 1 worker…"],
    [{ kind: "bot", doing: "writingToYou" } as const, "Writing to you…"],
    [{ kind: "bot", doing: "messagingWorker" } as const, "Messaging a worker…"],
    [{ kind: "bot", doing: "runningSubagent" } as const, "Running a subagent…"],
    [{ kind: "bot", doing: "working" } as const, "Working…"],
  ])("words %j as %s", (state, text) => {
    expect(courierWorkingLineText(state)).toBe(text);
  });
});
