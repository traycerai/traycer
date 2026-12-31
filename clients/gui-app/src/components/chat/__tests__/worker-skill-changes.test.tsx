import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { autoJudgeNoticeRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/schemas";
import {
  workerChange,
  laidInto,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import { assistantRecord } from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import {
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";

afterEach(cleanup);

/** Times are minutes into one morning. */
const MORNING = new Date(2026, 11, 21, 7, 0).getTime();
const at = (minute: number): number => MORNING + minute * 60_000;

function asked(id: string, minute: number): Message {
  return messageSchema.parse({
    role: "user",
    messageId: id,
    sender: { type: "user", userId: "owner-1" },
    message: {
      kind: "user",
      content: { type: "doc", content: [] },
      browserAnnotations: [],
    },
    timestamp: at(minute),
    sessionAnchor: null,
  });
}

/** Work of the bot's that the Focused view does not draw. */
function worked(id: string, minute: number): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: id,
    status: "completed",
    timestamp: at(minute),
    toolName: "Read",
    error: null,
  };
}

function said(text: string, minute: number): Record<string, unknown> {
  return {
    ...worked(text, minute),
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: text,
      responseId: null,
      expectReply: false,
    },
    agentMessageReceipt: null,
  };
}

function failed(id: string, minute: number): Record<string, unknown> {
  return {
    type: "error",
    blockId: id,
    status: "completed",
    timestamp: at(minute),
    message: "The provider is overloaded.",
    recoverable: false,
    code: "overloaded",
  };
}

function repliedElsewhere(id: string, minute: number): Record<string, unknown> {
  return {
    type: "text",
    blockId: id,
    status: "completed",
    timestamp: at(minute),
    text: "Done.",
    externalReply: { sendId: `send-${id}`, status: "posted" },
  };
}

/** A message sent while the turn ran, which cuts the turn there. */
function steered(id: string, minute: number): Record<string, unknown> {
  return {
    type: "steer",
    blockId: `block-${id}`,
    status: "completed",
    timestamp: at(minute),
    queueItemId: `queued-${id}`,
    messageId: id,
    content: { type: "doc", content: [] },
    mode: "safe_point",
    sender: null,
  };
}

/** The person stops the turn `turnId`. */
function stopped(turnId: string, minute: number): ChatEvent {
  return {
    eventId: `stopped-${turnId}`,
    type: "turn.stopped",
    timestamp: at(minute),
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: { reason: "user_requested", turnHadOutput: true },
  };
}

/** The rows the chat builds from its records. */
function rowsOf(
  messages: readonly Message[],
  events: readonly ChatEvent[],
): readonly ChatMessage[] {
  return renderHook(() =>
    useRenderedMessages({ ...renderedInput(messages), events }, DISPLAY),
  ).result.current;
}

function wordOf(segment: MessageSegment): string {
  if (segment.kind !== "tool") return segment.id;
  return (
    segment.skillChange?.name ?? segment.agentMessageSend?.message ?? segment.id
  );
}

/** What stands in each row of the bot's, in order; a message of the person's is its id. */
function standing(
  rows: readonly ChatMessage[],
): readonly (string | readonly string[])[] {
  return rows.map((row) =>
    row.role === "user" ? row.id : row.segments.map(wordOf),
  );
}

describe("where a worker's skill change stands in the bot's chat", () => {
  const conversation = rowsOf(
    [
      asked("first", 1),
      assistantRecord("one", at(2), [worked("read", 3), said("Done.", 6)]),
      asked("second", 20),
      assistantRecord("two", at(21), [said("Next.", 22)]),
    ],
    [],
  );

  it.each([
    [
      "during a turn, before what the bot did later",
      4,
      ["first", ["read", "notes", "Done."], "second", ["Next."]],
    ],
    [
      "while the bot was idle, at the end of its last turn",
      10,
      ["first", ["read", "Done.", "notes"], "second", ["Next."]],
    ],
    [
      "after the newest turn, at that turn's end",
      30,
      ["first", ["read", "Done."], "second", ["Next.", "notes"]],
    ],
    [
      "before the first turn, nowhere",
      0,
      ["first", ["read", "Done."], "second", ["Next."]],
    ],
  ])("made %s", (_when, minute, expected) => {
    expect(
      standing(
        laidInto(conversation, [workerChange("notes", at(minute))], null),
      ),
    ).toEqual(expected);
  });

  it("puts each of several between the bot's own steps, in the order they were made", () => {
    expect(
      standing(
        laidInto(
          conversation,
          [
            workerChange("notes", at(2.5)),
            workerChange("drafts", at(4)),
            workerChange("guide", at(5)),
          ],
          null,
        ),
      ),
    ).toEqual([
      "first",
      ["notes", "read", "drafts", "guide", "Done."],
      "second",
      ["Next."],
    ]);
  });

  it.each([
    [
      "before the first message sent while it ran",
      3.5,
      ["first", ["read", "notes"], "steer-1", ["grep"], "steer-2", []],
    ],
    [
      "between two of them",
      6,
      ["first", ["read"], "steer-1", ["notes", "grep"], "steer-2", []],
    ],
    [
      "after the last, not in the empty closing piece",
      12,
      ["first", ["read"], "steer-1", ["grep", "notes"], "steer-2", []],
    ],
  ])(
    "stands in the piece of a cut turn it was made in: %s",
    (_when, minute, expected) => {
      const cut = rowsOf(
        [
          asked("first", 1),
          assistantRecord("one", at(2), [
            worked("read", 3),
            steered("steer-1", 5),
            worked("grep", 7),
            steered("steer-2", 9),
          ]),
          asked("steer-1", 5),
          asked("steer-2", 9),
        ],
        [stopped("turn-one", 10)],
      );

      expect(
        standing(laidInto(cut, [workerChange("notes", at(minute))], null)),
      ).toEqual(expected);
    },
  );

  it.each([
    ["the error a turn ended in", failed("last", 6)],
    ["a reply the bot sent to another app", repliedElsewhere("last", 6)],
  ])("stands before or after %s, by when it was made", (_what, last) => {
    const turn = rowsOf(
      [assistantRecord("one", at(2), [worked("read", 3), last])],
      [],
    );

    expect(
      standing(
        laidInto(
          turn,
          [workerChange("notes", at(4)), workerChange("drafts", at(8))],
          null,
        ),
      ),
    ).toEqual([["read", "notes", "last", "drafts"]]);
  });

  it("stands after the first of two messages sent with nothing between them", () => {
    const cut = rowsOf(
      [
        asked("first", 1),
        assistantRecord("one", at(2), [
          worked("read", 3),
          steered("steer-1", 5),
          steered("steer-2", 9),
          worked("grep", 12),
        ]),
        asked("steer-1", 5),
        asked("steer-2", 9),
      ],
      [],
    );

    expect(
      standing(laidInto(cut, [workerChange("notes", at(7))], null)),
    ).toEqual(["first", ["read"], "steer-1", "steer-2", ["notes", "grep"]]);
  });
});

describe("a chat of which only a part is loaded", () => {
  const rows = rowsOf(
    [
      assistantRecord("one", at(2), [said("One.", 3)]),
      assistantRecord("two", at(10), [said("Two.", 11)]),
      assistantRecord("three", at(20), [said("Three.", 21)]),
    ],
    [],
  );
  /** The whole chat's index, with a notification's row after the second turn. */
  const index: readonly RowSkeletonEntry[] = [
    ...rows.map((row) => ({
      ...skeletonEntry(row.id),
      createdAt: row.createdAt,
    })),
    {
      ...skeletonEntry(autoJudgeNoticeRowId("notice-1")),
      createdAt: at(15),
    },
  ].toSorted((a, b) => a.createdAt - b.createdAt);
  const window: TranscriptWindow = windowOf({
    rowCount: index.length,
    spans: [],
    skeleton: index,
    skeletonComplete: true,
    invalidated: false,
  });

  it.each([
    ["during the turn that is not loaded", 12],
    ["after a notification's row that followed it, which is no turn", 16],
  ])("draws a change made %s only once that turn is", (_when, minute) => {
    const changes = [workerChange("notes", at(minute))];
    const [one, two, three] = rows;

    expect(standing(laidInto([one, three], changes, window))).toEqual([
      ["One."],
      ["Three."],
    ]);
    expect(standing(laidInto([one, two, three], changes, window))).toEqual([
      ["One."],
      ["Two.", "notes"],
      ["Three."],
    ]);
  });

  it("keeps a change in a turn that is not loaded while the index is replaced", () => {
    const [one, , three] = rows;
    const replaced = windowOf({
      rowCount: index.length,
      spans: [],
      skeleton: [],
      skeletonComplete: false,
      invalidated: true,
      carriedSkeleton: index,
    });

    expect(
      standing(
        laidInto([one, three], [workerChange("notes", at(12))], replaced),
      ),
    ).toEqual([["One."], ["Three."]]);
  });

  it("puts a change in the newest turn before the index names it", () => {
    const withoutNewest = windowOf({
      rowCount: index.length - 1,
      spans: [],
      skeleton: index.slice(0, -1),
      skeletonComplete: true,
      invalidated: false,
    });

    expect(
      standing(laidInto(rows, [workerChange("notes", at(22))], withoutNewest)),
    ).toEqual([["One."], ["Two."], ["Three.", "notes"]]);
  });

  it("keeps every row the object it was while the bot goes on in another turn", () => {
    const changes = [workerChange("notes", at(12))];
    const laid = laidInto(rows, changes, window);
    expect(laid[0]).toBe(rows[0]);
    expect(laid[1]).not.toBe(rows[1]);
    expect(laid[2]).toBe(rows[2]);

    // The next streamed token: the newest turn and the index are made anew.
    const streamed = { ...rows[2], content: "Three. And" };
    const next = laidInto([rows[0], rows[1], streamed], [...changes], {
      ...window,
      skeleton: [...index],
    });
    expect(next[0]).toBe(laid[0]);
    expect(next[1]).toBe(laid[1]);
    expect(next[2]).toBe(streamed);
  });

  it("keeps a change the segment it was while the turn that holds it goes on", () => {
    const changes = [workerChange("notes", at(22))];
    const running: ChatMessage = { ...rows[2], runState: "running" };
    const laid = laidInto([running], changes, null);
    expect(standing(laid)).toEqual([["Three.", "notes"]]);

    const streamed = { ...running, content: "Three. And" };
    const next = laidInto([streamed], changes, null);
    expect(next[0].segments[1]).toBe(laid[0].segments[1]);
  });
});
