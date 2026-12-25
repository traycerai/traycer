import { describe, expect, it } from "vitest";
import { crossQuestionQuote } from "@/lib/chats/cross-question-quote";
import {
  assembleFocusedTurn,
  type FocusedPartBlocks,
} from "@traycer/protocol/persistence/chat-transcript/focused-body";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  CHAT_ID,
  drawnView,
  FOCUSED_FIXTURES,
  focusedTurns,
  GREETING_ENDS,
  PEER_SETS,
  reduceChat,
  reducedRowDigests,
  SIBLING,
} from "./support/focused-turn-fixtures";

type AssistantRecord = Extract<OpenMessage, { readonly role: "assistant" }>;

/** The records' blocks as a turn stores them: a part ends at each steer. */
function partsAtSteers(
  records: readonly AssistantRecord[],
): FocusedPartBlocks[][] {
  const parts: FocusedPartBlocks[][] = [[]];
  for (const record of records) {
    let blocks: AssistantRecord["blocks"] = [];
    for (const block of record.blocks) {
      blocks.push(block);
      if (block.type !== "steer") continue;
      parts.at(-1)?.push({ messageId: record.messageId, blocks });
      parts.push([]);
      blocks = [];
    }
    parts.at(-1)?.push({ messageId: record.messageId, blocks });
  }
  return parts;
}

describe("assembleFocusedTurn", () => {
  it("gives nothing for a part of a record the envelopes do not hold", () => {
    expect(
      assembleFocusedTurn({
        parts: [[{ messageId: "m-absent", blocks: [] }]],
        envelopes: [],
        steered: [],
        events: [],
      }),
    ).toBeNull();
  });
});

/** Cross Question's quote of each waiting question, by block id. */
function waitingQuotes(messages: readonly OpenMessage[]): unknown {
  return messages.flatMap((message) =>
    message.role !== "assistant"
      ? []
      : message.blocks.flatMap((block) =>
          block.type !== "interview" || block.status !== "streaming"
            ? []
            : [
                {
                  blockId: block.blockId,
                  quote: crossQuestionQuote({
                    blockId: block.blockId,
                    status: block.status,
                    questions: block.questions,
                    answers: block.answers,
                    draftAnswers: block.draftAnswers,
                    outcome: block.outcome,
                    settlement: block.settlement,
                    error: block.error,
                    delivery: block.delivery,
                    forkedWithoutAnswer:
                      block.metadata?.["forkedWithoutAnswer"] === true,
                  }),
                },
              ],
        ),
  );
}

describe.each(FOCUSED_FIXTURES)("focused view: $name", (fixture) => {
  it("reduces each turn, or declines it for its reason", () => {
    const reduced = reduceChat(fixture.messages, fixture.events, fixture.cut);
    const turnKeys = [
      ...new Set(
        fixture.messages.flatMap((message) =>
          message.role === "assistant" && message.turnId !== null
            ? [message.turnId]
            : [],
        ),
      ),
    ];

    const declined: Record<string, string> = { ...fixture.declined };
    for (const key of fixture.mayDrawInOtherOrder) {
      if (reduced.declined[key] === "other-order") {
        declined[key] = "other-order";
      }
    }
    expect(reduced.declined).toEqual(declined);
    expect([...reduced.reducedTurns].sort()).toEqual(
      turnKeys.filter((key) => !(key in declined)).sort(),
    );
  });

  it("quotes each waiting question from the copy as from the whole", () => {
    const reduced = reduceChat(fixture.messages, fixture.events, fixture.cut);

    expect(waitingQuotes(reduced.messages)).toEqual(
      waitingQuotes(fixture.messages),
    );
  });

  it("projects each reduced turn to the whole turn's rows", () => {
    const { actual, expected } = reducedRowDigests(
      fixture.messages,
      fixture.events,
      fixture.cut,
    );

    expect(actual).toEqual(expected);
  });

  it("assembles each turn from its parts as its body", () => {
    for (const { turn, body } of focusedTurns(
      fixture.messages,
      fixture.events,
      fixture.cut,
    )) {
      if (turn === null || "declined" in body) continue;
      const assistants = body.records.flatMap((record) =>
        record.role === "assistant" ? [record] : [],
      );

      expect(
        assembleFocusedTurn({
          parts: partsAtSteers(assistants),
          envelopes: assistants.map((record) => ({ ...record, blocks: [] })),
          steered: [...turn.steeredUsers.values()],
          events: turn.events,
        }),
      ).toEqual({ records: body.records, events: body.events });
    }
  });

  it.each(PEER_SETS)(
    "draws the reduced chat as the whole one: $name",
    (set) => {
      const reduced = reduceChat(fixture.messages, fixture.events, fixture.cut);
      const whole = drawnView(
        fixture.messages,
        fixture.events,
        set.peers,
        fixture.cut,
      );
      const copy = drawnView(
        reduced.messages,
        reduced.events,
        set.peers,
        fixture.cut,
      );

      expect(copy.rows).toEqual(whole.rows);
      expect(copy.marks).toEqual(whole.marks);
    },
  );

  it.each(PEER_SETS)("is decided by its index entry alone: $name", (set) => {
    const rows = projectTranscriptRows({
      messages: fixture.messages,
      events: fixture.events,
      activeTurnId: null,
      chatId: CHAT_ID,
    });
    const { classes, exchangeAgentIds } = focusedRowClasses(
      rows,
      fixture.messages,
      fixture.events,
      fixture.cut,
    );
    const drawn = new Set(
      drawnView(fixture.messages, fixture.events, set.peers, fixture.cut)
        .projectedIds,
    );

    const wrong = rows.flatMap((row, index) => {
      const rowClass = classes[index];
      if (rowClass === "full" || fixture.drawnButHidden.includes(row.rowId)) {
        return [];
      }
      const ids = exchangeAgentIds[index];
      const expected =
        rowClass === "drawn" ||
        (ids !== null && ids.some((id) => set.peers.has(id)));
      return drawn.has(row.rowId) === expected
        ? []
        : [{ rowId: row.rowId, rowClass, ids, drawn: drawn.has(row.rowId) }];
    });
    expect(wrong).toEqual([]);
    expect(fixture.drawnButHidden.filter((id) => drawn.has(id))).toEqual([]);
  });
});

describe.each(GREETING_ENDS)("a greeting turn ended by $name", (ending) => {
  const { messages, events } = ending.chat;
  const rows = projectTranscriptRows({
    messages,
    events,
    activeTurnId: null,
    chatId: CHAT_ID,
  });
  const peers = new Map([[SIBLING, SIBLING]]);

  /** The next turn's error row as drawn, or `undefined` when it is not. */
  function errorRow(held: typeof messages, heldEvents: typeof events): unknown {
    const view = drawnView(held, heldEvents, peers, null);
    return view.rows.find(
      (_row, index) => view.joinedIds[index] === "assistant:t-failed",
    );
  }

  /** The reduced chat's records of the rows the index lists, less `without`. */
  function listed(without: readonly string[]) {
    const { classes } = focusedRowClasses(rows, messages, events, null);
    const unlisted = new Set(
      rows.flatMap((row, index) =>
        row.source.kind === "user" &&
        (classes[index] === "none" || without.includes(row.source.messageId))
          ? [row.source.messageId]
          : [],
      ),
    );
    const reduced = reduceChat(messages, events, null);
    return {
      messages: reduced.messages.filter(
        (message) => !unlisted.has(message.messageId),
      ),
      events: reduced.events,
    };
  }

  it("lists the row that ends it", () => {
    const { classes } = focusedRowClasses(rows, messages, events, null);

    expect(classes[rows.findIndex((row) => row.rowId === ending.thirdId)]).toBe(
      ending.rowClass,
    );
  });

  it("draws the next turn's error from the listed rows as from the whole chat", () => {
    const whole = errorRow(messages, events);
    const held = listed([]);

    expect(whole).toBeDefined();
    expect(errorRow(held.messages, held.events)).toEqual(whole);
  });

  it("loses that error when the row that ends it is left out", () => {
    const held = listed([ending.thirdId]);

    expect(errorRow(held.messages, held.events)).toBeUndefined();
  });
});
