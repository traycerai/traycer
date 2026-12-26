import { describe, expect, it } from "vitest";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { model } from "./transcript-list-rows-fixtures";
import {
  hostTranscript,
  hostSnapshot,
  turnRecord,
} from "./held-records-host-fixture";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  applyIndexChange,
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  planTranscriptHydration,
  mapWindowMessages,
  transcriptHydrationGaps,
  streamWindowMessage,
  updateWindowMessage,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * The host sends a subscriber whose index is current only the suffix of the
 * snapshot tail from the lowest row appended or updated since the revision it
 * holds, and an empty tail at `rowCount` when nothing changed. These tests seat
 * such a cut beside the full tail the host sends otherwise and assert the
 * window ends in the same state.
 */

const EPOCH = 4;
const HELD_ROWS = 6;
const CUT_FROM = 2;
const HELD_REVISION = 3;

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function userMessage(index: number, text: string): Message {
  return {
    role: "user",
    messageId: `m-${String(index)}`,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp: index,
    sessionAnchor: null,
  };
}

function skeletonEntry(index: number, digest: string): RowSkeletonEntry {
  return {
    rowId: `m-${String(index)}`,
    createdAt: 1000 + index,
    role: "user",
    byteLength: 128,
    bodyDigest: digest,
  };
}

const originalText = (index: number): string => `original ${String(index)}`;
const originalMessages = (count: number): Message[] =>
  Array.from({ length: count }, (_unused, index) =>
    userMessage(index, originalText(index)),
  );

/** The client after a re-base: the full tail over `[0, HELD_ROWS)` and the skeleton, at `HELD_REVISION`. */
function heldWindow(): TranscriptWindow {
  const seated = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: EPOCH,
      rowCount: HELD_ROWS,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        rowIds: originalMessages(HELD_ROWS).map((message) => message.messageId),
        messages: originalMessages(HELD_ROWS),
        events: [],
      },
    },
    null,
    null,
  );
  const skeletoned = applySkeletonChunk(seated, {
    epoch: EPOCH,
    fromOrdinal: 0,
    entries: Array.from({ length: HELD_ROWS }, (_unused, index) =>
      skeletonEntry(index, `d-${String(index)}`),
    ),
    isFinal: true,
  });
  return {
    ...skeletoned,
    indexRevision: HELD_REVISION,
    indexRevisionRebuilding: false,
  };
}

const CHANGED_TEXT = "changed";
const APPENDED_INDEX = HELD_ROWS;

/** What the host appended and rewrote: row `CUT_FROM` has a new body, one row is new. */
const changedRecords: Message[] = [
  userMessage(CUT_FROM, CHANGED_TEXT),
  userMessage(APPENDED_INDEX, "appended"),
];

type TailFrame = {
  readonly fromOrdinal: number;
  readonly rowIds: string[];
  readonly messages: Message[];
  readonly events: [];
};

function tailOf(from: number): TailFrame {
  const messages = [
    ...originalMessages(HELD_ROWS).filter(
      (_message, index) => index >= from && index !== CUT_FROM,
    ),
    ...changedRecords,
  ].sort((a, b) => a.timestamp - b.timestamp);
  return {
    fromOrdinal: from,
    rowIds: messages.map((message) => message.messageId),
    messages,
    events: [],
  };
}

function snapshotFrame(
  window: TranscriptWindow,
  rowCount: number,
  tail: TailFrame,
): TranscriptWindow {
  return applyWindowedSnapshot(
    window,
    { epoch: EPOCH, rowCount, indexRevision: HELD_REVISION, tail },
    null,
    null,
  );
}

function indexChanged(window: TranscriptWindow): TranscriptWindow {
  return applyIndexChange(window, {
    activeTurnId: null,
    epoch: EPOCH,
    rowCount: HELD_ROWS + 1,
    indexRevision: HELD_REVISION + 1,
    changes: [
      {
        type: "updated",
        entries: [
          { ordinal: CUT_FROM, entry: skeletonEntry(CUT_FROM, "d-new") },
        ],
      },
      { type: "appended", entries: [skeletonEntry(APPENDED_INDEX, "d-app")] },
    ],
  });
}

function seated(window: TranscriptWindow): {
  readonly texts: readonly string[];
  readonly rowCount: number;
  readonly revision: number;
  readonly invalidated: boolean;
} {
  return {
    texts: hydratedRecords(window).messages.map((message) =>
      message.role === "user" && message.message.kind === "user"
        ? JSON.stringify(message.message.content)
        : "",
    ),
    rowCount: window.rowCount,
    revision: window.indexRevision,
    invalidated: window.invalidated,
  };
}

describe("a cut snapshot tail seats the same window as the full tail", () => {
  /** The host sends the snapshot first, then the `indexChanged` that reconciles the index. */
  const run = (from: number): TranscriptWindow =>
    indexChanged(snapshotFrame(heldWindow(), HELD_ROWS + 1, tailOf(from)));

  it("an appended row and a changed row end in the same hydrated rows and records", () => {
    const cut = run(CUT_FROM);
    const full = run(0);

    // The client's own `updated` handling drops the fresh spans of a row it was
    // not told the new digest of; it does so for both tails, and the records
    // stay held for every row.
    expect(cut.spans).toEqual([]);
    expect(full.spans).toEqual([]);
    expect(seated(cut)).toEqual(seated(full));
    expect(cut.invalidated).toBe(false);
    expect(cut.rowCount).toBe(HELD_ROWS + 1);
    const texts = seated(cut).texts.join("|");
    expect(texts).toContain(originalText(0));
    expect(texts).toContain(originalText(1));
    expect(texts).toContain(CHANGED_TEXT);
    expect(texts).toContain("appended");
    expect(texts).not.toContain(originalText(CUT_FROM));
  });

  it("an empty cut at the row count leaves every held span and record in place", () => {
    const held = heldWindow();
    const result = applyWindowedSnapshot(
      held,
      {
        epoch: EPOCH,
        rowCount: HELD_ROWS,
        indexRevision: HELD_REVISION,
        tail: { fromOrdinal: HELD_ROWS, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );

    expect(result.invalidated).toBe(false);
    expect(seated(result)).toEqual(seated(held));
  });
});

describe("the turn a client holds active keeps its own copy of the turn's records", () => {
  const TURN = "turn-live";
  const ROWS = 2;

  function assistantTurn(usage: { totalTokens: number } | null): Message {
    return {
      role: "assistant",
      messageId: "a-live",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          blockId: "b-live",
          status: "completed",
          timestamp: 5,
          type: "text",
          text: "reply",
          providerNotice: null,
        },
      ],
      startedAt: 5,
      timestamp: 5,
      turnId: TURN,
      usage:
        usage === null
          ? null
          : { inputTokens: 1, outputTokens: 1, totalTokens: usage.totalTokens },
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
      blocksVersion: 7,
    };
  }

  function seatTail(
    window: TranscriptWindow,
    record: Message,
    activeTurnId: string | null,
  ): TranscriptWindow {
    return applyWindowedSnapshot(
      window,
      {
        epoch: EPOCH,
        rowCount: ROWS,
        indexRevision: HELD_REVISION,
        tail: {
          fromOrdinal: 1,
          rowIds: [`assistant:${TURN}`],
          messages: [record],
          events: [],
        },
      },
      activeTurnId,
      null,
    );
  }

  function usageHeld(window: TranscriptWindow): number | null {
    const record = hydratedRecords(window).messages.find(
      (message) => message.messageId === "a-live",
    );
    return record?.role === "assistant"
      ? (record.usage?.totalTokens ?? null)
      : null;
  }

  function windowHoldingTurnWithoutUsage(): TranscriptWindow {
    const rebased = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: EPOCH,
        rowCount: ROWS,
        indexRevision: null,
        tail: {
          fromOrdinal: 0,
          rowIds: ["m-0", `assistant:${TURN}`],
          messages: [userMessage(0, "ask"), assistantTurn(null)],
          events: [],
        },
      },
      TURN,
      null,
    );
    return {
      ...rebased,
      indexRevision: HELD_REVISION,
      indexRevisionRebuilding: false,
    };
  }

  it("a serve with a newer usage and the same blocks is not seated while the turn is active, and is once it has ended", () => {
    const held = windowHoldingTurnWithoutUsage();
    expect(usageHeld(held)).toBeNull();

    const whileActive = seatTail(
      held,
      assistantTurn({ totalTokens: 99 }),
      TURN,
    );
    expect(usageHeld(whileActive)).toBeNull();

    const afterEnd = seatTail(
      whileActive,
      assistantTurn({ totalTokens: 99 }),
      null,
    );
    expect(usageHeld(afterEnd)).toBe(99);
  });
});

describe("a turn's held message against the parts a host answers with", () => {
  const TURN = "turn-long";
  const HELD_BLOCKS = ["b1", "b2", "b3", "b4", "b5", "b6"];

  function part(messageId: string, blockIds: readonly string[]): Message {
    return {
      role: "assistant",
      messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: blockIds.map((blockId) => ({
        blockId,
        status: "completed",
        timestamp: 5,
        type: "text",
        text: blockId,
        providerNotice: null,
      })),
      startedAt: 5,
      timestamp: 5,
      turnId: TURN,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
      blocksVersion: blockIds.length,
    };
  }

  function answer(
    window: TranscriptWindow,
    messages: Message[],
    activeTurnId: string | null,
  ): TranscriptWindow {
    return applyWindowedSnapshot(
      window,
      {
        epoch: EPOCH,
        rowCount: 1,
        indexRevision: HELD_REVISION,
        tail: {
          fromOrdinal: 0,
          rowIds: [`assistant:${TURN}`],
          messages,
          events: [],
        },
      },
      activeTurnId,
      null,
    );
  }

  function holdingWholeMessage(activeTurnId: string | null): TranscriptWindow {
    return answer(
      emptyTranscriptWindow(),
      [part("a-long", HELD_BLOCKS)],
      activeTurnId,
    );
  }

  function shownBlockIds(window: TranscriptWindow): string[] {
    return hydratedRecords(window).messages.flatMap((message) =>
      message.role === "assistant"
        ? message.blocks.map((block) => block.blockId)
        : [],
    );
  }

  it.each([
    { state: "settled", activeTurnId: null },
    { state: "active", activeTurnId: TURN },
  ])(
    "shows each block once when the $state turn's message comes back in parts",
    ({ activeTurnId }) => {
      const served = answer(
        holdingWholeMessage(activeTurnId),
        [
          part("a-long", ["b1", "b2"]),
          part("a-long:cont:2", ["b3", "b4"]),
          part("a-long:cont:3", ["b5", "b6"]),
        ],
        activeTurnId,
      );

      expect(shownBlockIds(served)).toEqual(HELD_BLOCKS);
    },
  );

  it("keeps the held message over a shorter copy that comes back alone", () => {
    const served = answer(
      holdingWholeMessage(null),
      [part("a-long", ["b1", "b2"])],
      null,
    );

    expect(shownBlockIds(served)).toEqual(HELD_BLOCKS);
  });

  it.each([
    { state: "settled", activeTurnId: null, write: updateWindowMessage },
    { state: "active", activeTurnId: TURN, write: streamWindowMessage },
  ])(
    "keeps a block the $state turn added to its first part over a delayed answer in parts",
    ({ activeTurnId, write }) => {
      const parts = [
        part("a-long", ["b1", "b2"]),
        part("a-long:cont:2", ["b3", "b4"]),
      ];
      const written = write(
        answer(emptyTranscriptWindow(), parts, activeTurnId),
        "a-long",
        () => part("a-long", ["b1", "b2", "b2-late"]),
        null,
      );
      expect(written.held).toBe(true);

      const delayed = applyRangeResponse(
        written.window,
        {
          requestId: "req-delayed",
          epoch: EPOCH,
          fromOrdinal: 0,
          rowIds: [`assistant:${TURN}`],
          incompleteRowIds: [],
          messages: parts,
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: true,
        },
        activeTurnId,
        null,
      );

      expect(shownBlockIds(delayed)).toEqual([
        "b1",
        "b2",
        "b2-late",
        "b3",
        "b4",
      ]);
    },
  );
});

describe("a snapshot retires only the rows from its cut", () => {
  it.each([0, CUT_FROM, HELD_ROWS])(
    "keeps the records before an empty tail at %i",
    (fromOrdinal) => {
      const held = heldWindow();
      const next = applyWindowedSnapshot(
        held,
        {
          epoch: EPOCH,
          indexRevision: HELD_REVISION,
          rowCount: HELD_ROWS,
          tail: { fromOrdinal, rowIds: [], messages: [], events: [] },
        },
        null,
        null,
      );
      expect(hydratedRecords(next).messages).toEqual(
        originalMessages(fromOrdinal),
      );
      expect(next.spans.flatMap((span) => span.rowIds)).toEqual(
        originalMessages(fromOrdinal).map((message) => message.messageId),
      );
      expect(next.staleSpans).toEqual([]);
      expect(planTranscriptHydration(next, null, [])).toEqual(
        fromOrdinal === HELD_ROWS
          ? null
          : { fromOrdinal, toOrdinal: HELD_ROWS },
      );
    },
  );

  it("keeps the beginning of a span when a reconnect shortens the list", () => {
    const next = applyWindowedSnapshot(
      heldWindow(),
      {
        epoch: EPOCH,
        indexRevision: null,
        rowCount: CUT_FROM,
        tail: { fromOrdinal: CUT_FROM, rowIds: [], messages: [], events: [] },
      },
      null,
      null,
    );
    expect(next.skeletonComplete).toBe(false);
    expect(hydratedRecords(next).messages).toEqual(originalMessages(CUT_FROM));
    expect(next.records.messages.size).toBe(CUT_FROM);
  });
});

it("discards an unnamed crossing span before a shorter index arrives", () => {
  const held = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: EPOCH,
      rowCount: 4,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: originalMessages(4), events: [] },
    },
    null,
    null,
  );
  expect(held.spans[0].rowIds).toEqual(["", "", "", ""]);
  const next = applyWindowedSnapshot(
    held,
    {
      epoch: EPOCH,
      rowCount: 3,
      indexRevision: null,
      tail: { fromOrdinal: 3, messages: [], events: [] },
    },
    null,
    null,
  );
  const rendered = hydratedRecords(next).messages.map(({ messageId }) => ({
    ...model(messageId),
    role: "user" as const,
  }));
  const rows = transcriptListRows({
    window: next,
    rendered,
    splitLongTurns: true,
    oldHistory: null,
  });
  expect(rows.filter((row) => row.kind === "hydrated")).toEqual([]);
  expect(rendered).toEqual([]);
  expect(planTranscriptHydration(next, null, [])).toEqual({
    fromOrdinal: 0,
    toOrdinal: 3,
  });
});

it("asks again when a renamed reply can no longer prove its old row", () => {
  const reply = turnRecord({
    turnId: "draft",
    messageId: "reply",
    startedAt: 1,
    blocks: [],
    imageState: null,
  });
  const entries = [
    skeletonEntry(0, "a"),
    {
      ...skeletonEntry(1, "b"),
      role: "assistant" as const,
      rowId: "assistant:draft",
    },
    skeletonEntry(2, "c"),
  ];
  const held = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: EPOCH,
      rowCount: 3,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        rowIds: entries.map((row) => row.rowId),
        messages: [userMessage(0, "ask"), reply, userMessage(2, "later")],
        events: [],
      },
    },
    "draft",
    null,
  );
  const indexed = applySkeletonChunk(held, {
    epoch: EPOCH,
    fromOrdinal: 0,
    isFinal: true,
    entries,
  });
  const renamed = mapWindowMessages(
    indexed,
    (message) =>
      message.role === "assistant"
        ? { ...message, turnId: "provider" }
        : message,
    null,
  );
  expect(renamed.spans[0].rowIds[1]).toBe("assistant:draft");
  const next = applyWindowedSnapshot(
    renamed,
    {
      epoch: EPOCH,
      rowCount: 3,
      indexRevision: HELD_REVISION,
      tail: { fromOrdinal: 2, messages: [], events: [] },
    },
    "provider",
    null,
  );
  expect(planTranscriptHydration(next, null, [])).toEqual({
    fromOrdinal: 0,
    toOrdinal: 3,
  });
});

it("keeps a shared turn record without claiming the omitted slice", () => {
  const host = hostTranscript("none", 10);
  const { snapshot } = hostSnapshot(host, EPOCH);
  const held = applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: EPOCH,
      rowCount: snapshot.rowCount,
      indexRevision: null,
      tail: snapshot.tail,
    },
    null,
    null,
  );
  const indexed = applySkeletonChunk(held, {
    epoch: EPOCH,
    fromOrdinal: 0,
    isFinal: true,
    entries: [...host.entries],
  });
  const next = applyWindowedSnapshot(
    indexed,
    {
      epoch: EPOCH,
      rowCount: snapshot.rowCount,
      indexRevision: HELD_REVISION,
      tail: { fromOrdinal: 13, messages: [], events: [] },
    },
    null,
    null,
  );
  expect(next.records.messages.has("old-turn")).toBe(true);
  expect(
    transcriptHydrationGaps(next, { fromOrdinal: 11, toOrdinal: 18 }),
  ).toEqual([{ fromOrdinal: 13, toOrdinal: 18 }]);
});
