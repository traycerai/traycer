import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import { foldOutsideExchanges } from "@/components/courier/courier-outside-folds";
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
const REACTION = { kind: "reaction", emoji: "👍", removed: false } as const;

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
      number: null,
      count: 1,
      written: true,
      open,
      sends: sentAt.map((at) => ({
        blockId: `${eventId}-${String(at)}`,
        at,
        rowKey: eventId,
      })),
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
    teamChat: true,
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
      row("note", outside(2, REACTION), null),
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
          {
            kind: "placeholder",
            key: "unloaded",
            ordinal: 0,
            entry: null,
            provenance: "index",
          },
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
          teamChat: true,
          group: true,
          authors: null,
          viewerUserId: null,
          ownerUserId: null,
        },
      );

      expect(marks.unreadMore).toBe(true);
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

describe("courierThreadMarks, a private chat with a finished outside exchange", () => {
  /** A finished message from Priya, or a note of what they did, as the app reads it. */
  function finished(
    index: number,
    note: NonNullable<ChatMessage["externalMessage"]>["note"] | null,
  ): TranscriptListRow {
    const model = outside(index, note);
    if (model.externalMessage === undefined) throw new Error("not external");
    return row(
      model.id,
      {
        ...model,
        senderUserId: "outside:U-priya",
        externalMessage: { ...model.externalMessage, ended: true },
      },
      null,
    );
  }

  /** A finished event a trigger brought, kept without its details: it names no sender. */
  function triggered(index: number): TranscriptListRow {
    const event = finished(index, null);
    if (event.kind !== "hydrated" || event.model.externalMessage === undefined)
      throw new Error("not external");
    const { externalMessage } = event.model;
    return {
      ...event,
      model: {
        ...event.model,
        externalMessage: {
          ...externalMessage,
          sender: { ...externalMessage.sender, displayName: null },
        },
      },
    };
  }

  /** What the viewer's own chat draws of `rows`, with the folds of `open` opened. */
  function drawn(
    rows: ReadonlyArray<TranscriptListRow>,
    turnEvents: ReadonlyMap<string, ReadonlyArray<string>>,
    open: ReadonlyArray<string>,
  ): { readonly rows: number; readonly group: boolean } {
    const folded = foldOutsideExchanges({
      rows,
      turnEvents,
      waitingEvents: new Set(),
      openEvents: new Set(open),
      closedEvents: new Set(),
      before: null,
      isOnScreen: () => false,
      followsEnd: true,
    }).rows;
    const marks = courierThreadMarks(folded, {
      now: AT,
      unseen: null,
      greetedAt: null,
      teamChat: true,
      group: false,
      authors: null,
      viewerUserId: "u-1",
      ownerUserId: "u-1",
    });
    return { rows: folded.length, group: marks.group };
  }

  const mine = row("mine", makeMessageAt(0, "user", AT), null);

  it("is a group chat with a fold that begins with a note and holds a message, closed or open", () => {
    const rows = [mine, finished(1, REACTION), finished(2, null)];

    expect(drawn(rows, new Map(), [])).toEqual({ rows: 2, group: true });
    expect(drawn(rows, new Map(), ["message-1"])).toEqual({
      rows: 3,
      group: true,
    });
  });

  it("stays private with a fold of an event a trigger brought, closed or open", () => {
    const answer = bubble(2);
    const rows = [mine, triggered(1), row(answer.id, answer, null)];
    const turnEvents = new Map([[answer.id, ["message-1"]]]);

    expect(drawn(rows, turnEvents, [])).toEqual({ rows: 2, group: false });
    expect(drawn(rows, turnEvents, ["message-1"])).toEqual({
      rows: 3,
      group: false,
    });
  });

  it("stays private with a fold of a webhook's requests, closed or open", () => {
    const request = (index: number): TranscriptListRow => {
      const model = makeMessageAt(index, "user", AT + index);
      return row(
        model.id,
        {
          ...model,
          externalMessage: {
            sender: { displayName: null, provider: "webhook" },
            replyable: false,
            late: false,
            ended: true,
            webhook: {
              bindingId: "b1",
              name: "Alerts",
              title: "Disk is full",
              fields: [],
              raw: "{}",
              cut: false,
              test: false,
            },
          },
        },
        null,
      );
    };
    const rows = [mine, request(1), request(2)];

    expect(drawn(rows, new Map(), [])).toEqual({ rows: 2, group: false });
    expect(drawn(rows, new Map(), ["message-1"])).toEqual({
      rows: 3,
      group: false,
    });
  });

  it("stays private with a fold of a note and what the bot did about it, closed or open", () => {
    const answer = bubble(2);
    const rows = [mine, finished(1, REACTION), row(answer.id, answer, null)];
    const turnEvents = new Map([[answer.id, ["message-1"]]]);

    expect(drawn(rows, turnEvents, [])).toEqual({ rows: 2, group: false });
    expect(drawn(rows, turnEvents, ["message-1"])).toEqual({
      rows: 3,
      group: false,
    });
  });
});
