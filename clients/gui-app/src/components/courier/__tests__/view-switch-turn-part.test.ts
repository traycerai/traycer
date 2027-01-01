import "../../../../__tests__/test-browser-apis";
import { describe, expect, it } from "vitest";
import {
  placeInDrawnPart,
  placeInOtherView,
} from "@/components/chat/chat-reader-anchor";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  assistantTurnPartCuts,
  assistantTurnPartIndexOfSegment,
  assistantTurnPartKey,
} from "@/stores/chats/assistant-turn-parts";
import type { CourierExchangePeers } from "@/components/courier/courier-bot-exchanges";
import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
import { setSegmentSource } from "@/stores/chats/segment-block-ids";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import {
  assistant,
  call,
  completed,
  doc,
  FOCUSED_FIXTURES,
  PEER_SETS,
  personMessage,
  reduceChat,
  renderedRows,
  sendToPerson,
  type FocusedFixture,
  type Raw,
} from "./support/focused-turn-fixtures";

/**
 * Which part of a long turn a switch opens at. Each view has its own window, and
 * the Focused one holds a turn without most of its work.
 */

/** The part of its turn that draws `blockId` in a view with these rows. */
function partOf(row: ChatMessage, blockId: string): string {
  return assistantTurnPartKey(
    row.id,
    assistantTurnPartCuts(row.segments),
    assistantTurnPartIndexOfSegment(row.segments, blockId),
  );
}

/** A reader at `blockId`, as the list with this row saves the place. */
function readingAt(row: ChatMessage, blockId: string): SavedChatTabScrollState {
  const key = partOf(row, blockId);
  return {
    mode: "free-scrolling",
    anchorMessageId: key,
    anchorRowKey: row.id,
    anchorIndex: 0,
    offset: 0,
    readerAnchorReading: {
      key,
      blockId,
      tagName: "P",
      headFingerprint: "fingerprint",
      occurrence: 0,
      offsetInRow: 0,
      rowWidth: 640,
    },
  };
}

/** `rows` as the Focused view draws them. */
function inFocused(
  { cut }: FocusedFixture,
  peers: CourierExchangePeers,
  rows: readonly ChatMessage[],
): readonly ChatMessage[] {
  const isOld = (row: ChatMessage): boolean =>
    cut !== null && row.createdAt < cut;
  return [
    ...rows.filter(isOld),
    ...projectCourierTranscript({
      exchangePeers: peers,
      messages: rows.filter((row) => !isOld(row)),
      judgingApprovalIds: new Set(),
    }),
  ];
}

/** The rows of the two windows: Detailed's, and Focused's with shorter turns. */
function windowsOf(fixture: FocusedFixture) {
  const reduced = reduceChat(fixture.messages, fixture.events, fixture.cut);
  return {
    whole: renderedRows(fixture.messages, fixture.events),
    short: renderedRows(reduced.messages, reduced.events),
  };
}

interface Reader {
  readonly row: ChatMessage;
  readonly blockId: string;
}

function readersOf(rows: readonly ChatMessage[]): readonly Reader[] {
  return rows
    .filter(({ role }) => role === "assistant")
    .flatMap((row) => row.segments.map(({ id }) => ({ row, blockId: id })));
}

/** Twelve notes, each with a call, and a send to the person after every fourth. */
function notesAndSends(): FocusedFixture {
  const blocks: Raw[] = [];
  for (let at = 0; at < 12; at += 1) {
    blocks.push(
      {
        blockId: `note-${String(at)}`,
        type: "text",
        timestamp: 10 + at * 10,
        status: "completed",
        text: `Working note ${String(at)}`,
        providerNotice: null,
      },
      call(`read-${String(at)}`, 12 + at * 10, {}),
    );
    if (at % 4 === 3)
      blocks.push(sendToPerson(`tell-${String(at)}`, 14 + at * 10, {}));
  }
  return {
    ...FOCUSED_FIXTURES[0],
    name: "a long turn of notes, with sends between them",
    messages: [
      personMessage("ask", doc("Please do it"), 1),
      assistant("t-1", blocks, 200),
    ],
    events: [completed("t-1", 201)],
    cut: null,
  };
}

const CASES = [...FOCUSED_FIXTURES, notesAndSends()].flatMap((fixture) =>
  PEER_SETS.map(({ name, peers }) => ({
    title: `${fixture.name}, ${name}`,
    fixture,
    peers,
  })),
);

/** A transcript held whole, with no index of its rows. */
const NO_INDEX = { index: [], held: [] };

describe("a switch inside a long turn", () => {
  it.each(CASES)(
    "opens Detailed at the part that draws what is read in Focused: $title",
    ({ fixture, peers }) => {
      const { whole, short } = windowsOf(fixture);
      const shown = inFocused(fixture, peers, short);
      for (const { row, blockId } of readersOf(shown)) {
        const place = placeInOtherView(
          readingAt(row, blockId),
          shown,
          short,
          NO_INDEX,
        );
        const detailed = whole.find(({ id }) => id === row.id);
        if (place === null || detailed === undefined)
          throw new Error(`Detailed has no row for ${row.id}`);

        expect(
          (placeInDrawnPart(place, whole) ?? place).anchorMessageId,
          blockId,
        ).toBe(partOf(detailed, blockId));
      }
    },
  );

  it.each(CASES)(
    "opens Focused where one window for both views would: $title",
    ({ fixture, peers }) => {
      const { whole, short } = windowsOf(fixture);
      const wholeInFocused = inFocused(fixture, peers, whole);
      const opened = inFocused(fixture, peers, short);
      for (const { row, blockId } of readersOf(whole)) {
        const place = placeInOtherView(
          readingAt(row, blockId),
          whole,
          wholeInFocused,
          NO_INDEX,
        );
        if (place === null) throw new Error("expected a place");
        const openedAt = (rows: readonly ChatMessage[]) =>
          (placeInDrawnPart(place, rows) ?? place).anchorMessageId;

        expect(openedAt(opened), blockId).toBe(openedAt(wholeInFocused));
      }
    },
  );

  it("keeps a place in a part named by an id that an earlier subagent's child has", () => {
    const text = (id: string, messageId: string): MessageSegment => {
      const segment: MessageSegment = {
        id,
        kind: "text",
        markdown: id,
        isStreaming: false,
      };
      setSegmentSource(segment, messageId);
      return segment;
    };
    const [turn] = renderedRows(
      notesAndSends().messages,
      notesAndSends().events,
    ).filter(({ role }) => role === "assistant");
    const row: ChatMessage = {
      ...turn,
      segments: [
        text("first", "r1"),
        {
          id: "worker",
          kind: "subagent",
          name: "reviewer",
          agentType: null,
          task: "Review",
          progressUpdates: [],
          result: null,
          isStreaming: false,
          endState: null,
          stopped: false,
          startedAt: null,
          durationMs: null,
          spawnToolCallId: null,
          parentId: null,
          workflowMeta: null,
          toolImageResults: [],
          children: [
            { id: "last", kind: "text", markdown: "", isStreaming: false },
          ],
        },
        text("middle", "r2"),
        text("last", "r2"),
      ],
    };
    const key = assistantTurnPartKey(
      row.id,
      assistantTurnPartCuts(row.segments),
      2,
    );
    const place = { ...readingAt(row, "last"), anchorMessageId: key };

    expect(placeInDrawnPart(place, [row])?.anchorMessageId).toBe(key);
    const switched = placeInOtherView(
      { ...place, readerAnchorReading: undefined },
      [row],
      [row],
      { index: [], held: [] },
    );
    expect(switched?.anchorMessageId).toBe(key);
    // A paragraph being read inside the subagent is not the part of that name.
    const inSubagent = placeInOtherView(
      {
        ...readingAt(row, "worker"),
        readerAnchorReading: place.readerAnchorReading,
      },
      [row],
      [row],
      { index: [], held: [] },
    );
    expect(inSubagent?.anchorMessageId).toBe(`${row.id}#worker`);
  });

  it("tells the parts of the long turn apart", () => {
    const { whole, short } = windowsOf(notesAndSends());
    const shown = inFocused(notesAndSends(), PEER_SETS[0].peers, short);

    const parts = ["tell-3", "tell-7", "tell-11"].map((blockId) => {
      const reader = readersOf(shown).find((at) => at.blockId === blockId);
      if (reader === undefined) throw new Error(`${blockId} is not drawn`);
      const place = placeInOtherView(
        readingAt(reader.row, blockId),
        shown,
        short,
        NO_INDEX,
      );
      return place && placeInDrawnPart(place, whole)?.anchorMessageId;
    });

    expect(new Set(parts).size).toBe(3);
  });
});
