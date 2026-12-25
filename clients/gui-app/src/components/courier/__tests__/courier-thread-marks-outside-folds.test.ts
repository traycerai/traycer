import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  courierThreadMarks,
  type CourierThreadMarks,
} from "@/components/courier/courier-thread-marks";
import type {
  OutsideFoldEdges,
  TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const AT = new Date(2026, 11, 11, 9, 30).getTime();

function row(
  key: string,
  model: ChatMessage,
  outsideFold: OutsideFoldEdges | null,
): TranscriptListRow {
  return {
    kind: "hydrated",
    key,
    ordinal: null,
    model,
    part: null,
    ...(outsideFold === null ? {} : { outsideFold }),
  };
}

/** A bot turn drawing one bubble. */
function bubble(index: number): ChatMessage {
  const at = AT + index;
  return {
    ...makeMessageAt(index, "assistant", at),
    segments: [personSend(`send-${String(index)}`, "Done.", at)],
  };
}

function outside(
  index: number,
  note: NonNullable<ChatMessage["externalMessage"]>["note"] | null,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", AT + index),
    externalMessage: {
      sender: { displayName: "Priya Shah", provider: "slack" },
      replyable: true,
      late: false,
      ...(note === null ? {} : { note }),
    },
  };
}

function divider(
  eventId: string,
  open: boolean,
  sentAt: ReadonlyArray<number>,
): OutsideFoldEdges {
  return {
    head: {
      events: [eventId],
      label: "Priya Shah · #eng",
      count: 1,
      open,
      sentAt,
    },
    end: false,
    endsAtLine: false,
  };
}

function marksOf(rows: ReadonlyArray<TranscriptListRow>): CourierThreadMarks {
  return courierThreadMarks(rows, {
    now: AT,
    unseen: null,
    greetedAt: null,
    group: true,
    authors: null,
    viewerUserId: null,
    ownerUserId: null,
  });
}

describe("courierThreadMarks around an outside fold", () => {
  it("ends the bot's run at a closed divider and marks nothing for it", () => {
    const marks = marksOf([
      row("before", bubble(1), null),
      row("fold", outside(2, null), divider("message-2", false, [])),
      row("after", bubble(3), null),
    ]);

    expect([...marks.authorStart]).toEqual(["before", "after"]);
    expect([...marks.afterRunEnd]).toEqual(["fold"]);
    expect(marks.personBubbleTime.size).toBe(0);
  });

  it("starts a new run after the last row of an open fold", () => {
    const marks = marksOf([
      row("message", outside(1, null), divider("message-1", true, [])),
      row("answer", bubble(2), { head: null, end: true, endsAtLine: false }),
      row("after", bubble(3), null),
    ]);

    expect([...marks.authorStart]).toEqual(["answer", "after"]);
    expect([...marks.afterRunEnd]).toEqual(["answer", "after"]);
  });

  it("ends the bot's run at a note with nothing of the person's under it", () => {
    const marks = marksOf([
      row("before", bubble(1), null),
      row(
        "note",
        outside(2, { kind: "reaction", emoji: "👍", removed: false }),
        null,
      ),
      row("after", bubble(3), null),
    ]);

    expect([...marks.authorStart]).toEqual(["before", "after"]);
    expect([...marks.afterRunEnd]).toEqual(["note"]);
    expect(marks.personBubbleTime.size).toBe(0);
  });

  it.each([
    { state: "closed", open: false, unread: { from: "fold", count: 1 } },
    { state: "open", open: true, unread: { from: null, count: 0 } },
  ])(
    "counts the unseen sends a $state divider holds from the divider alone",
    ({ open, unread }) => {
      const marks = courierThreadMarks(
        [
          row(
            "fold",
            outside(1, null),
            divider("message-1", open, [AT, AT + 2]),
          ),
        ],
        {
          now: AT + 3,
          unseen: { after: AT + 1, upTo: AT + 3 },
          greetedAt: null,
          group: true,
          authors: null,
          viewerUserId: null,
          ownerUserId: null,
        },
      );

      expect({ from: marks.unreadFrom, count: marks.unreadCount }).toEqual(
        unread,
      );
    },
  );

  it("opens a new run for the part of a turn that stands after an open fold", () => {
    const turn: ChatMessage = {
      ...makeMessageAt(2, "assistant", AT + 2),
      segments: ["first", "second"].map((id) => ({
        id,
        kind: "text",
        markdown: id,
        isStreaming: false,
      })),
    };
    const part = (
      key: string,
      index: number,
      outsideFold: OutsideFoldEdges | null,
    ): TranscriptListRow => ({
      kind: "hydrated",
      key,
      ordinal: null,
      model: turn,
      part: { index, count: 2 },
      ...(outsideFold === null ? {} : { outsideFold }),
    });

    const marks = marksOf([
      row("message", outside(1, null), divider("message-1", true, [])),
      part("answer", 0, { head: null, end: true, endsAtLine: false }),
      part("after", 1, null),
    ]);

    expect([...marks.authorStart]).toEqual(["answer", "after"]);
  });
});
