import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { buildChatFindRows } from "@/components/chat/chat-find";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { stampOf } from "@/stores/chats/__tests__/request-test-support";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

type Block = Extract<Message, { role: "assistant" }>["blocks"][number];

function fileChange(
  blockId: string,
  filePath: string,
  stamped: boolean,
): Block {
  return {
    type: "file_change",
    blockId,
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: "a".repeat(64),
    afterHash: "b".repeat(64),
    additions: 1,
    deletions: 1,
    reason: "snapshot",
    request: stamped ? stampOf("req-1", null, null) : null,
    status: "completed",
    timestamp: 2001,
  };
}

const SENDER = {
  type: "agent",
  harnessId: "copilot",
  agentId: "copilot-agent",
  displayName: "Copilot",
  reply: { expectsReply: false },
  inReplyTo: null,
} as const;

function renderedTurn(
  blocks: ReadonlyArray<Block>,
  liveBlocks: ReadonlyArray<Block> | null,
): ReadonlyArray<MessageSegment> {
  const assistant: Message = {
    role: "assistant",
    messageId: "turn-1",
    sender: SENDER,
    blocks: [...blocks],
    startedAt: 2000,
    timestamp: 2000,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
  const input: RenderedMessagesInput = {
    messages: [assistant],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage:
      liveBlocks === null
        ? null
        : {
            turnId: "turn-1",
            blocks: [...liveBlocks],
            startedAt: 2000,
            blocksVersion: 1,
            imageResolutions: [],
            imageResolutionsVersion: 0,
            timestamp: 2000,
            sender: SENDER,
            reasoningEffort: null,
            serviceTier: null,
          },
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: "epic-1",
    ownerId: "chat-1",
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const { result } = renderHook(() =>
    useRenderedMessages(input, DISPLAY_CONTEXT),
  );
  return result.current[0]?.segments ?? [];
}

function renderedSegments(
  blocks: ReadonlyArray<Block>,
  liveBlocks: ReadonlyArray<Block> | null,
): ReadonlyArray<MessageSegment> {
  return renderedTurn(blocks, liveBlocks).filter(
    (segment) => segment.kind === "file_change" || segment.kind === "approval",
  );
}

const APPROVAL_BLOCKS: ReadonlyArray<Block> = [
  fileChange("appr:file-change:0", "/repo/a.ts", true),
  fileChange("appr:file-change:1", "/repo/b.ts", false),
  fileChange("appr:file-change:2", "/repo/c.ts", false),
  // Another approval whose id begins with this one's, and an edit that asked nothing.
  fileChange("appr2:file-change:0", "/repo/other.ts", false),
  fileChange("plain-edit", "/repo/plain.ts", false),
];

describe("a file edit that became a permission request", () => {
  it("folds its approval's unstamped rows into one segment and leaves any other row alone", () => {
    const segments = renderedSegments(APPROVAL_BLOCKS, null);

    expect(
      segments.map((segment) =>
        segment.kind === "file_change"
          ? [segment.id, segment.request?.paths ?? null]
          : null,
      ),
    ).toEqual([
      ["appr:file-change:0", ["/repo/a.ts", "/repo/b.ts", "/repo/c.ts"]],
      ["appr2:file-change:0", null],
      ["plain-edit", null],
    ]);
  });

  it("keeps every folded edit in the finished turn's Changes group", () => {
    const group = renderedTurn(APPROVAL_BLOCKS, null).find(
      (segment) => segment.kind === "file_change_group",
    );

    expect(
      group?.kind === "file_change_group"
        ? group.files.map((file) => file.filePath)
        : null,
    ).toEqual([
      "/repo/a.ts",
      "/repo/b.ts",
      "/repo/c.ts",
      "/repo/other.ts",
      "/repo/plain.ts",
    ]);
  });

  it("is one segment while the turn is live, though its row reaches the list from both the saved record and the live turn", () => {
    const stamped = fileChange("appr:file-change:0", "/repo/a.ts", true);
    const segments = renderedSegments([stamped], [stamped]);

    expect(segments.map((segment) => segment.id)).toEqual([
      "appr:file-change:0",
    ]);
  });

  it("draws a command prompt's card once while live, from the stamped copy, when the other copy of its block is unstamped", () => {
    const approval: Block = {
      type: "approval",
      blockId: "appr-cmd",
      status: "completed",
      timestamp: 2001,
      toolName: "Bash",
      description: null,
      inputSummary: "ls",
      inputDetail: null,
      decision: { approved: false, reason: null },
      request: null,
    };
    const segments = renderedSegments(
      [{ ...approval, request: stampOf("req-cmd", null, null) }],
      [approval],
    );

    expect(segments).toEqual([
      expect.objectContaining({
        id: "appr-cmd",
        request: stampOf("req-cmd", null, null),
      }),
    ]);
    expect(
      buildChatActivityTimeline(segments, {
        turnState: "active",
        promotedToolBlockIds: new Set(),
        hideReasoning: false,
      }).map((item) =>
        item.kind === "segment" ? `segment:${item.segment.id}` : item.kind,
      ),
    ).toEqual(["segment:appr-cmd"]);
  });

  it("stands on its own in the timeline, while an unstamped edit still joins the activity run", () => {
    const [stamped, , plain] = renderedSegments(APPROVAL_BLOCKS, null);
    const timeline = (segments: ReadonlyArray<MessageSegment>) =>
      buildChatActivityTimeline(segments, {
        turnState: "complete",
        promotedToolBlockIds: new Set(),
        hideReasoning: false,
      }).map((item) =>
        item.kind === "segment" ? `segment:${item.segment.id}` : item.kind,
      );

    expect(timeline([plain, stamped, plain])).toEqual([
      "activity_group",
      "segment:appr:file-change:0",
      "activity_group",
    ]);
  });

  it("adds no search text, which the card's find-skip covers", () => {
    const rows = (segments: ReadonlyArray<MessageSegment>) => {
      const message: ChatMessage = {
        ...makeMessage(1, "assistant"),
        segments: [...segments],
      };
      return buildChatFindRows([message], "tile", new Set(), {
        hideReasoning: false,
        queuePauseReasonProtocolSupported: null,
        splitLongTurns: true,
        drawnReplyQuote: null,
        isBotConversationRow: () => false,
      })
        .flatMap((row) => row.units.map((unit) => unit.text))
        .join("\n");
    };
    const [stamped, , plain] = renderedSegments(APPROVAL_BLOCKS, null);

    expect(rows([plain])).toContain("plain.ts");
    expect(rows([stamped])).not.toContain("a.ts");
  });

  it("is kept in a bot's transcript, and an unstamped edit is dropped", () => {
    const [stamped, , plain] = renderedSegments(APPROVAL_BLOCKS, null);
    const drawn = projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages: [
        { ...makeMessage(0, "user"), content: "what changed?" },
        {
          ...makeMessage(1, "assistant"),
          segments: [plain, stamped],
          completedAt: 2,
        },
      ],
      judgingApprovalIds: new Set(),
    }).flatMap((row) =>
      row.role === "user" ? [] : row.segments.map((segment) => segment.id),
    );

    expect(drawn).toEqual([stamped.id]);
  });
});
