import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  DISPLAY,
  FULL_META,
  renderedInput,
  sendToPerson,
  subagent,
} from "@/components/courier/__tests__/courier-send-fixtures";
import {
  assistantRecord,
  botSend,
  SEND_RECORD_ID,
} from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { useHeldCourierRows } from "@/components/courier/use-held-courier-rows";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** What one turn holding one send to the person is made of. */
interface Turn {
  readonly text: string;
  readonly startedAt: number;
  readonly quote: string;
  readonly card: string;
  readonly costUsd: number;
  readonly preview: string;
}

const TURN: Turn = {
  text: "The deploy is green.",
  startedAt: 1_000,
  quote: "Can you check the deploy?",
  card: "scout",
  costUsd: 1,
  preview: "Let me look.",
};

const ROW = makeMessage(1, "assistant");

/** The projection of `turn`, built from new objects as each rebuild is. */
function project(turn: Turn): ReadonlyArray<ChatMessage> {
  const send = {
    ...sendToPerson({
      id: "send-1",
      message: turn.text,
      status: "completed",
      parentId: turn.card,
    }),
    startedAt: turn.startedAt,
    quotedPersonMessage: {
      messageId: "person-message-1",
      text: turn.quote,
      senderUserId: "user-1",
    },
  };
  return projectCourierTranscript({
    exchangePeers: NO_EXCHANGE_PEERS,
    judgingApprovalIds: new Set(),
    messages: [
      {
        ...ROW,
        content: turn.preview,
        completedAt: 2,
        assistantMeta: { ...FULL_META, costUsd: turn.costUsd },
        segments: [subagent(turn.card, null, [send])],
      },
    ],
  });
}

function hold(): {
  readonly drawn: () => ReadonlyArray<ChatMessage>;
  readonly rebuild: (rows: ReadonlyArray<ChatMessage>) => void;
} {
  const view = renderHook(
    (rows: ReadonlyArray<ChatMessage>) => useHeldCourierRows(rows),
    { initialProps: project(TURN) },
  );
  return { drawn: () => view.result.current, rebuild: view.rerender };
}

afterEach(() => {
  cleanup();
});

/** The bot's turn with its send, after `hidden` of its own work. */
function builtTurn(hidden: ReadonlyArray<Record<string, unknown>>): Message {
  const send = botSend();
  if (send.role !== "assistant") throw new Error("expected the bot's turn");
  return assistantRecord(SEND_RECORD_ID, 100, [...send.blocks, ...hidden]);
}

const PEER = "bot-2";
const HIDDEN_COMMAND: Record<string, unknown> = {
  type: "tool_call",
  blockId: "hidden-command",
  toolName: "Bash",
  status: "completed",
  timestamp: 110,
  error: null,
};

/** The held rows of `builtTurn(blocks)`, from the transcript's own builder. */
function holdBuilt(blocks: ReadonlyArray<Record<string, unknown>>) {
  const peers = new Map([[PEER, PEER]]);
  const view = renderHook(
    (turn: Message) => {
      const rows = useRenderedMessages(renderedInput([turn]), DISPLAY);
      return useHeldCourierRows(
        projectCourierTranscript({
          exchangePeers: peers,
          judgingApprovalIds: new Set(),
          messages: rows,
        }),
      );
    },
    { initialProps: builtTurn(blocks) },
  );
  return {
    drawn: () => view.result.current,
    rebuild: (next: ReadonlyArray<Record<string, unknown>>) => {
      view.rerender(builtTurn(next));
    },
  };
}

/** A message to another chat, which a bot view draws as a line. */
function messageToChat(
  blockId: string,
  status: "completed" | "errored",
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    status,
    timestamp: 101,
    agentMessageSend: {
      receiverAgentId: PEER,
      message: "Over to you.",
      responseId: null,
      expectReply: false,
    },
    agentMessageReceipt: null,
    error: status === "errored" ? "send refused" : null,
  };
}

function documentEdit(
  blockId: string,
  timestamp: number,
): Record<string, unknown> {
  return {
    type: "artifact_operation",
    blockId,
    status: "completed",
    timestamp,
    operation: "update",
    kind: "spec",
    artifactId: "doc-1",
  };
}

function skillChange(
  blockId: string,
  version: string,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    toolName: "Bash",
    status: "completed",
    timestamp: 101,
    error: null,
    skillChange: {
      operation: "update",
      environmentId: "env-1",
      skillId: "notes",
      version,
      name: "notes",
      waiting: false,
    },
  };
}

describe("useHeldCourierRows", () => {
  it("keeps a bot turn's row, as the transcript builds it, while only work it hides moves on", () => {
    const rows = holdBuilt([]);
    const first = rows.drawn();
    expect(first).toHaveLength(1);

    rows.rebuild([HIDDEN_COMMAND]);

    expect(rows.drawn()[0]).toBe(first[0]);
  });

  it.each([
    [
      "a second message to the chat",
      [messageToChat("to-chat", "completed")],
      [
        messageToChat("to-chat", "completed"),
        messageToChat("to-chat-again", "completed"),
      ],
    ],
    [
      "the message failing",
      [messageToChat("to-chat", "completed")],
      [messageToChat("to-chat", "errored")],
    ],
    [
      "a later edit of the same document",
      [documentEdit("edit-1", 101)],
      [documentEdit("edit-1", 101), documentEdit("edit-2", 102)],
    ],
    [
      "a new version of the skill",
      [skillChange("save-1", "v2")],
      [skillChange("save-1", "v3")],
    ],
    [
      "a later change of a skill",
      [skillChange("save-1", "v2")],
      [skillChange("save-1", "v2"), skillChange("save-2", "v3")],
    ],
  ])(
    "keeps a turn with a line while hidden work moves on, and draws %s",
    (_name, line, changed) => {
      const rows = holdBuilt(line);
      const first = rows.drawn();
      expect(first[0]?.segments).toHaveLength(2);

      rows.rebuild([...line, HIDDEN_COMMAND]);
      expect(rows.drawn()[0]).toBe(first[0]);

      rows.rebuild([...changed, HIDDEN_COMMAND]);
      expect(rows.drawn()[0]).not.toBe(first[0]);
    },
  );

  it("keeps the row drawn before across a rebuild that draws the same, whatever the turn's preview says", () => {
    const rows = hold();
    const first = rows.drawn();
    const rebuilt = project({ ...TURN, preview: "Still looking." });
    expect(rebuilt[0]).not.toBe(first[0]);

    rows.rebuild(rebuilt);

    expect(rows.drawn()).toBe(first);
  });

  it.each<[string, Partial<Turn>]>([
    ["text", { text: "The deploy is red." }],
    ["time", { startedAt: 2_000 }],
    ["quote", { quote: "Is it deployed?" }],
    ["lifted card", { card: "tester" }],
    ["assistant meta", { costUsd: 2 }],
  ])("draws the new row when its %s changes", (_name, change) => {
    const rows = hold();
    const rebuilt = project({ ...TURN, ...change });

    rows.rebuild(rebuilt);

    expect(rows.drawn()[0]).toBe(rebuilt[0]);
  });
});
