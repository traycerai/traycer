import { landingOfJumpTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";
import { setSegmentSource } from "@/stores/chats/segment-block-ids";
import { describe, expect, it } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { buildChatActivityTimeline } from "@/components/chat/chat-activity-groups";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { courierExchangeOf } from "@/components/courier/courier-bot-exchanges";
import {
  joinSandboxesAcrossRows,
  rowDrawing,
  sandboxLineEnds,
} from "@/components/courier/courier-sandbox-lines";
import {
  courierRowPlaces,
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
} from "@/components/courier/courier-transcript-projection";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

const BASE = new Date(2026, 11, 25, 10).getTime();
const PEERS = new Map([["peer-agent", "peer-chat"]]);

function call(id: string, startedAt: number): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "Read",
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
    startedAt,
    durationMs: 1,
    parentId: null,
  };
}

function sandbox(id: string, startedAt: number): ToolSegment {
  return {
    ...call(id, startedAt),
    toolName: "traycer_sandbox_create",
    sandbox: {
      sandboxId: id,
      hostId: `host-${id}`,
      name: id,
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
    },
  };
}

function send(id: string, receiverAgentId: string, at: number): ToolSegment {
  return {
    ...call(id, at),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId,
      message: `message ${id}`,
      responseId: `response-${id}`,
      expectReply: false,
    },
  };
}

function turn(
  index: number,
  segments: ReadonlyArray<ToolSegment>,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", BASE + index * 1_000),
    completedAt: BASE + index * 1_000 + 10,
    segments,
  };
}

function fromAgent(index: number, agentId: string): ChatMessage {
  return {
    ...makeMessageAt(index, "user", BASE + index * 1_000),
    agentSenderInfo: {
      agentId,
      senderTitle: agentId,
      expectReply: false,
      responseId: null,
    },
  };
}

/** The rows a bot's chat draws, as the chat's list builds them. */
function draw(
  messages: ReadonlyArray<ChatMessage>,
  window: TranscriptWindow | null,
): ReadonlyArray<ChatMessage> {
  const adjacent = courierRowsAdjacent(messages, window, PEERS);
  return joinCourierLinesAcrossRows(
    joinSandboxesAcrossRows(
      projectCourierTranscript({
        messages,
        judgingApprovalIds: new Set(),
        exchangePeers: PEERS,
      }),
      adjacent,
    ).rows,
    adjacent,
  );
}

/** The sandboxes on each line drawn, line by line. */
function sandboxLines(
  rows: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ReadonlyArray<string>> {
  return rows.flatMap((row) =>
    buildChatActivityTimeline(row.segments, {
      turnState: "complete",
      promotedToolBlockIds: new Set(),
      hideReasoning: false,
    }).flatMap((item) =>
      item.kind === "sandbox_group"
        ? [item.segments.map((segment) => segment.id)]
        : [],
    ),
  );
}

describe("sandboxes a bot creates over several turns", () => {
  it("draws one line for turns that only hidden messages separate", () => {
    const rows = draw(
      [
        turn(1, [sandbox("a", BASE + 1_000)]),
        fromAgent(2, "a-worker"),
        turn(3, [call("read", BASE + 3_000), sandbox("b", BASE + 3_001)]),
        fromAgent(4, "traycer:system"),
        turn(5, [sandbox("c", BASE + 5_000), sandbox("d", BASE + 5_001)]),
      ],
      null,
    );
    expect(rows.map((row) => row.id)).toEqual(["message-1"]);
    expect(sandboxLines(rows)).toEqual([["a", "b", "c", "d"]]);
  });

  it("starts a new line below a message to or from the person", () => {
    const rows = draw(
      [
        turn(1, [sandbox("a", BASE + 1_000)]),
        makeMessageAt(2, "user", BASE + 2_000),
        turn(3, [sandbox("b", BASE + 3_000)]),
        fromAgent(4, "a-worker"),
        turn(5, [
          sandbox("c", BASE + 5_000),
          send("reply", COURIER_PERSON_RECIPIENT, BASE + 5_001),
          sandbox("d", BASE + 5_002),
        ]),
        fromAgent(6, "a-worker"),
        turn(7, [sandbox("e", BASE + 7_000)]),
      ],
      null,
    );
    expect(sandboxLines(rows)).toEqual([["a"], ["b", "c"], ["d", "e"]]);
    expect(rows.map((row) => row.segments.map(({ id }) => id))).toEqual([
      ["a"],
      [],
      ["b", "c"],
      ["reply", "d", "e"],
    ]);
  });

  it("joins past the lines for other bots, which then join each other", () => {
    const rows = draw(
      [
        turn(1, [
          sandbox("a", BASE + 1_000),
          send("sent", "peer-agent", BASE + 1_001),
        ]),
        turn(2, [sandbox("b", BASE + 2_000)]),
        fromAgent(3, "peer-agent"),
        turn(4, [sandbox("c", BASE + 4_000)]),
      ],
      null,
    );
    expect(sandboxLines(rows)).toEqual([["a", "b", "c"]]);
    expect(
      rows
        .flatMap((row) => [row, ...row.segments])
        .flatMap((item) => courierExchangeOf(item)?.messages ?? []),
    ).toEqual([2]);
  });

  it("starts a new line on a new day", () => {
    const tomorrow = new Date(2026, 11, 26, 0, 1).getTime();
    const rows = draw(
      [turn(1, [sandbox("a", BASE)]), turn(2, [sandbox("b", tomorrow)])],
      null,
    );
    expect(sandboxLines(rows)).toEqual([["a"], ["b"]]);
  });

  it("joins across a row only once it has loaded and shows nothing", () => {
    const first = turn(1, [sandbox("a", BASE + 1_000)]);
    const hidden = fromAgent(2, "a-worker");
    const last = turn(3, [sandbox("b", BASE + 3_000)]);
    const index = {
      rowCount: 3,
      skeleton: [first, hidden, last].map((row) => skeletonEntry(row.id)),
      skeletonComplete: true,
      invalidated: false,
    };
    const unloaded = windowOf({
      ...index,
      spans: [span(0, [first.id]), span(2, [last.id])],
    });
    expect(sandboxLines(draw([first, last], unloaded))).toEqual([["a"], ["b"]]);
    const loaded = windowOf({
      ...index,
      spans: [span(0, [first.id, hidden.id, last.id])],
    });
    expect(sandboxLines(draw([first, hidden, last], loaded))).toEqual([
      ["a", "b"],
    ]);
  });

  it("keeps a joined row the same object until its sandboxes change", () => {
    const messages = [
      turn(1, [sandbox("a", BASE + 1_000)]),
      turn(2, [sandbox("b", BASE + 2_000)]),
    ];
    const before = draw(messages, null).at(0);
    expect(draw(messages, null).at(0)).toBe(before);
    const grown = [...messages, turn(3, [sandbox("c", BASE + 3_000)])];
    expect(draw(grown, null).at(0)).not.toBe(before);
  });

  it("names the row that draws a moved sandbox, and where its line ends", () => {
    const { rows, moved } = joinSandboxesAcrossRows(
      [
        turn(1, [sandbox("a", BASE + 1_000)]),
        turn(2, [call("read", BASE + 2_000), sandbox("b", BASE + 2_001)]),
        turn(3, [sandbox("c", BASE + 3_000)]),
      ],
      () => true,
    );
    expect(rows.map((row) => row.id)).toEqual(["message-1", "message-2"]);
    const drawing = (messageId: string, blockId: string | null) =>
      rowDrawing(moved, rows, messageId, blockId);
    expect(drawing("message-2", "b")).toBe("message-1");
    expect(drawing("message-2", "read")).toBe("message-2");
    expect(drawing("message-2", null)).toBe("message-2");
    expect(drawing("message-3", null)).toBe("message-1");
    expect(
      sandboxLineEnds(
        moved,
        // Loaded, and not named by the index yet.
        courierRowPlaces(
          windowOf({
            rowCount: 9,
            spans: [
              span(4, ["message-1", "message-2"]),
              span(8, ["message-3"]),
            ],
            skeleton: [],
            skeletonComplete: false,
            invalidated: false,
          }),
        ).ordinalOf,
      ),
    ).toEqual(new Map([["message-1", 9]]));
  });
});

it("redirects both the host and local address of a sandbox joined above a reply", () => {
  const first = sandbox("a", BASE + 1000);
  const second = sandbox("b", BASE + 2000);
  const reply = send("reply", COURIER_PERSON_RECIPIENT, BASE + 2001);
  setSegmentSource(first, "m1");
  setSegmentSource(second, "m2");
  setSegmentSource(reply, "m2");
  const messages = [turn(1, [first]), turn(2, [second, reply])];
  const shown = projectCourierTranscript({
    messages,
    judgingApprovalIds: new Set(),
    exchangePeers: PEERS,
  });
  const { rows, moved } = joinSandboxesAcrossRows(
    shown,
    courierRowsAdjacent(messages, null, PEERS),
  );
  const target = landingOfJumpTarget({
    messages,
    target: { kind: "block", blockId: "b" },
    transcriptWindow: Object.assign(emptyTranscriptWindow(), { turns: {} }),
    located: {
      status: "found",
      ordinal: 1,
      row: { rowId: messages[1].id, blockId: "b" },
    },
    locateGivenUp: false,
  });
  if (!target) throw new Error("missing sandbox");
  expect(target).toEqual({
    rowId: "message-2",
    blockId: 'part:["m2","tool","b"]',
  });
  expect(rows[0].segments.map((s) => s.id)).toEqual(["a", "b"]);
  expect(rowDrawing(moved, rows, target.rowId, target.blockId)).toBe(
    "message-1",
  );
  expect(rowDrawing(moved, rows, target.rowId, "b")).toBe("message-1");
  expect(rowDrawing(moved, rows, target.rowId, "reply")).toBe("message-2");
});
