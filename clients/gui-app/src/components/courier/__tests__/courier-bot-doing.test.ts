import { describe, expect, it } from "vitest";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  courierBotDoing,
  courierWorkingLineState,
  courierWorkingLineText,
  type CourierBotDoing,
} from "@/components/courier/courier-bot-doing";
import type {
  SetupCardViewModel,
  SetupWorkspaceState,
} from "@/components/chat/segments/setup-card-segment";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import type {
  ChatMessage,
  CommandSegment,
  FileChangeSegment,
  PlanSegmentModel,
  MessageSegment,
  SubagentSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/** The receiver of a send in a case that is not about who receives it. */
const receiverIsAWorker = (): ChatTitleKind => "agent";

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

function fileChange(isStreaming: boolean): FileChangeSegment {
  return {
    id: "file-1",
    kind: "file_change",
    filePath: "/repo/src/app.ts",
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: null,
    afterHash: null,
    additions: 0,
    deletions: 0,
    sourceBlockIds: ["file-1"],
    reason: "snapshot",
    isStreaming,
    endState: null,
    parentId: null,
  };
}

function fileChangeGroup(
  files: ReadonlyArray<FileChangeSegment>,
): MessageSegment {
  return {
    id: "group-1",
    kind: "file_change_group",
    files,
    artifacts: [],
    checkpointManifest: null,
    hasLaterOverlappingChanges: false,
  };
}

function plan(isStreaming: boolean): PlanSegmentModel {
  return {
    id: "plan-1",
    kind: "plan",
    planId: "plan-1",
    planStatus: "awaiting_approval",
    harnessId: "claude",
    source: {
      harnessId: "claude",
      sessionId: "session-1",
      turnId: "turn-1",
      kind: "approval-plan",
    },
    title: null,
    summary: null,
    markdownPreview: "",
    fullContentRef: null,
    steps: [],
    actions: [],
    approvalId: null,
    supersededByPlanId: null,
    isStreaming,
    contentIdentity: "plan-1",
  };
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
    ["a streaming file change", [fileChange(true)], "editing"],
    [
      "a file change group with one file streaming",
      [fileChangeGroup([fileChange(false), fileChange(true)])],
      "editing",
    ],
    [
      "a file change group with none streaming",
      [fileChangeGroup([fileChange(false)])],
      "working",
    ],
    ["a streaming plan", [plan(true)], "thinking"],
    ["a running subagent", [subagent(true)], "runningSubagent"],
    ["a compaction", [compaction("streaming")], "compacting"],
    ["a retry notice", [notice("streaming", "retry")], "retrying"],
    [
      "a streaming notice that is not a retry",
      [notice("streaming", undefined)],
      "working",
    ],
    ["a send to the person", [streamingSend("person")], "writingToYou"],
    ...[
      "traycer_reply",
      "mcp__traycer_a2a__traycer_reply",
      "traycer_a2a__traycer_reply",
      "traycer_a2a/traycer_reply",
      "traycer_a2a.traycer_reply",
      "traycer_a2a_traycer_reply",
    ].map(
      (name) =>
        [
          `an unstamped open ${name}`,
          [tool(name, {})],
          "writingToYou",
        ] as const,
    ),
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
    [
      "another server's reply tool",
      [tool("mcp__other__traycer_reply", {})],
      "usingTool",
    ],
    [
      "a progress line naming Traycer's reply tool",
      [tool("Running: @traycer_a2a/traycer_reply", {})],
      "usingTool",
    ],
    ["a hook", [tool("PreToolUse hook", {})], "usingTool"],
  ];

  it.each(cases)("%s", (_name, segments, expected) => {
    expect(courierBotDoing([running(segments)], null, receiverIsAWorker)).toBe(
      expected,
    );
  });
});

describe("courierBotDoing: who a send goes to", () => {
  it("recognizes a stamped person send even when its open tool name is unknown", () => {
    const stampedUnknown = tool("future_reply_tool", {
      agentMessageSend: {
        receiverAgentId: "person",
        message: "hello",
        responseId: null,
        expectReply: false,
      },
    });

    expect(
      courierBotDoing([running([stampedUnknown])], null, receiverIsAWorker),
    ).toBe("writingToYou");
  });

  it("does not read a finished reply call as an active step", () => {
    expect(
      courierBotDoing(
        [
          running([
            tool("traycer_reply", { status: "completed", isStreaming: false }),
          ]),
        ],
        null,
        receiverIsAWorker,
      ),
    ).toBe("working");
  });

  it.each([
    ["agent", "messagingWorker"],
    ["bot", "messagingBot"],
    ["thread", "messagingThread"],
    ["chat", "sendingMessage"],
  ] as const)("names a send to a %s chat as %s", (kind, expected) => {
    expect(
      courierBotDoing([running([streamingSend("agent-7")])], null, (chatId) =>
        chatId === "agent-7" ? kind : "chat",
      ),
    ).toBe(expected);
  });
});

describe("courierBotDoing: which segment and which row", () => {
  it("takes the latest segment in flight over an earlier one", () => {
    expect(
      courierBotDoing(
        [running([streaming("reasoning", true), tool("Grep", {})])],
        null,
        receiverIsAWorker,
      ),
    ).toBe("searching");
  });

  it("falls back to an earlier streaming segment when the trailing tool is done", () => {
    expect(
      courierBotDoing(
        [
          running([
            streaming("reasoning", true),
            tool("Grep", { isStreaming: false, status: "completed" }),
          ]),
        ],
        null,
        receiverIsAWorker,
      ),
    ).toBe("thinking");
  });

  it("is working when nothing is in flight", () => {
    expect(
      courierBotDoing(
        [
          running([
            streaming("reasoning", false),
            tool("Grep", { isStreaming: false, status: "completed" }),
          ]),
        ],
        null,
        receiverIsAWorker,
      ),
    ).toBe("working");
  });

  it("is working before the row has any segment", () => {
    expect(courierBotDoing([running([])], null, receiverIsAWorker)).toBe(
      "working",
    );
  });

  it("is stopping while the row is stopping, whatever is in flight", () => {
    expect(
      courierBotDoing(
        [row([tool("Bash", {})], "stopping")],
        null,
        receiverIsAWorker,
      ),
    ).toBe("stopping");
  });

  it("is working when no assistant row is running", () => {
    expect(
      courierBotDoing(
        [makeMessage(0, "user"), row([tool("Bash", {})], null)],
        null,
        receiverIsAWorker,
      ),
    ).toBe("working");
  });

  it("reads the last running assistant row, not an earlier one", () => {
    expect(
      courierBotDoing(
        [
          running([tool("Bash", {})]),
          { ...running([tool("Grep", {})]), id: "message-2" },
        ],
        null,
        receiverIsAWorker,
      ),
    ).toBe("searching");
  });
});

describe("courierBotDoing: an edit in the rendered shape", () => {
  it("reads Editing files for a streaming file change, even with an older command still running", () => {
    expect(
      courierBotDoing(
        [running([command(true), fileChange(true)])],
        null,
        receiverIsAWorker,
      ),
    ).toBe("editing");
  });
});

describe("courierBotDoing: a steered turn split over several rows", () => {
  const TURN = "turn-steered";
  const EARLIER_TURN = "turn-earlier";

  function slice(
    turnKey: string,
    part: number,
    segments: ReadonlyArray<MessageSegment>,
    runState: ChatMessage["runState"],
  ): ChatMessage {
    return {
      ...row(segments, runState),
      id: `${assistantRowId(turnKey)}:part:${String(part)}`,
    };
  }

  const steer = makeMessage(5, "user");

  it("finds a command still running in the turn's earlier slice", () => {
    const messages = [
      slice(TURN, 0, [command(true)], null),
      steer,
      slice(TURN, 1, [], "running"),
    ];

    expect(courierBotDoing(messages, TURN, receiverIsAWorker)).toBe(
      "runningCommand",
    );
  });

  it("does not match the earlier slice without the active turn id", () => {
    const messages = [
      slice(TURN, 0, [command(true)], null),
      steer,
      slice(TURN, 1, [], "running"),
    ];

    expect(courierBotDoing(messages, null, receiverIsAWorker)).toBe("working");
  });

  it("lets the latest step in the running row win over the earlier slice's", () => {
    const messages = [
      slice(TURN, 0, [command(true)], null),
      steer,
      slice(TURN, 1, [tool("Read", {})], "running"),
    ];

    expect(courierBotDoing(messages, TURN, receiverIsAWorker)).toBe("reading");
  });

  it("ignores a streaming step in an earlier turn's row", () => {
    const messages = [
      slice(EARLIER_TURN, 0, [command(true)], null),
      makeMessage(6, "user"),
      slice(TURN, 0, [], "running"),
    ];

    expect(courierBotDoing(messages, TURN, receiverIsAWorker)).toBe("working");
  });

  it("is stopping when the running row is stopping, whatever an earlier slice has", () => {
    const messages = [
      slice(TURN, 0, [command(true)], null),
      steer,
      slice(TURN, 1, [], "stopping"),
    ];

    expect(courierBotDoing(messages, TURN, receiverIsAWorker)).toBe("stopping");
  });
});

describe("courierBotDoing: a worktree being set up", () => {
  function setupRow(
    isActive: boolean,
    states: ReadonlyArray<SetupWorkspaceState>,
  ): ChatMessage {
    const model: SetupCardViewModel = {
      aggregate: {
        epicId: "epic-1",
        ownerId: "chat-1",
        ownerKind: "chat",
        state: states[0],
      },
      workspaces: states.map((state, index) => ({
        workspacePath: `/repo-${String(index)}`,
        label: `repo-${String(index)}`,
        state,
        setupExitCode: null,
        terminalSessionId: null,
        worktreePath: null,
        branch: null,
        errorMessage: null,
        retryFolderIntent: null,
      })),
      createdAt: 1,
      isActive,
    };
    return {
      ...makeMessage(0, "system"),
      segments: [
        {
          id: "setup-1",
          kind: "setup-card",
          model,
          viewTabId: "tab-1",
          anchorMessageId: null,
          isGenesisPin: false,
        },
      ],
    };
  }

  it("names a worktree being created, before any assistant row", () => {
    const doing = courierBotDoing(
      [setupRow(true, ["creating"])],
      null,
      receiverIsAWorker,
    );

    expect(doing).toBe("creatingWorktree");
    expect(courierWorkingLineText({ kind: "bot", doing })).toBe(
      "Creating worktree",
    );
  });

  it.each<
    readonly [
      string,
      boolean,
      ReadonlyArray<SetupWorkspaceState>,
      CourierBotDoing,
    ]
  >([
    ["a live setup script", true, ["setting-up"], "settingUpWorktree"],
    [
      "one repository failed and one still setting up",
      true,
      ["failed", "setting-up"],
      "settingUpWorktree",
    ],
    [
      "one repository setting up and one still being created",
      true,
      ["setting-up", "creating"],
      "creatingWorktree",
    ],
    ["a closed window stranded mid-setup", false, ["setting-up"], "working"],
    ["a finished setup", true, ["ready"], "working"],
  ])("reads %s", (_name, isActive, states, expected) => {
    expect(
      courierBotDoing([setupRow(isActive, states)], null, receiverIsAWorker),
    ).toBe(expected);
  });

  it.each([
    ["the turn's step in flight", [command(true)], "runningCommand"],
    ["the setup when the turn has no step", [], "settingUpWorktree"],
  ] as const)("names %s", (_name, segments, expected) => {
    expect(
      courierBotDoing(
        [setupRow(true, ["setting-up"]), running(segments)],
        null,
        receiverIsAWorker,
      ),
    ).toBe(expected);
  });
});

describe("the working line's state and wording", () => {
  it("waits on the workers once the bot's turn ended and workers work", () => {
    expect(
      courierWorkingLineState({
        working: false,
        doing: "working",
        workers: 13,
      }),
    ).toEqual({ kind: "waiting" });
  });

  it("has nothing to say with no turn and no worker working", () => {
    expect(
      courierWorkingLineState({
        working: false,
        doing: "working",
        workers: 0,
      }),
    ).toEqual({ kind: "none" });
    expect(courierWorkingLineText({ kind: "none" })).toBeNull();
  });

  it.each([["the bot works with workers running", true, 3]])(
    "shows the bot's own step when %s",
    (_name, working, workers) => {
      expect(
        courierWorkingLineState({ working, doing: "reading", workers }),
      ).toEqual({ kind: "bot", doing: "reading" });
    },
  );

  it.each([
    [{ kind: "waiting" } as const, "Waiting on workers"],
    [{ kind: "bot", doing: "writingToYou" } as const, "Writing to you"],
    [{ kind: "bot", doing: "messagingWorker" } as const, "Messaging a worker"],
    [{ kind: "bot", doing: "messagingBot" } as const, "Messaging a bot"],
    [{ kind: "bot", doing: "messagingThread" } as const, "Messaging a thread"],
    [{ kind: "bot", doing: "sendingMessage" } as const, "Sending a message"],
    [{ kind: "bot", doing: "runningSubagent" } as const, "Running a subagent"],
    [{ kind: "bot", doing: "working" } as const, "Working"],
  ])("words %j as %s", (state, text) => {
    expect(courierWorkingLineText(state)).toBe(text);
  });
});
